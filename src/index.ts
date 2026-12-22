import { z } from 'zod';
import {
  settlegrid,
  extractApiKey,
  createPaymentCapability,
  generateServerCard,
  buildMultiProtocol402,
  InvalidKeyError,
  InsufficientCreditsError,
  RateLimitedError,
  ToolDisabledError,
  ToolNotFoundError,
} from '@settlegrid/mcp';
import {
  MATERIAL_THERMAL_SPECS,
  ISO6946_SURFACE_RESISTANCES,
  PART_L_2021_LIMITS,
  BNG_STATUTORY_FACTORS,
  calculateIso6946UValue,
  calculateUkBngMetric,
  calculateMcsHeatPumpSizing,
  checkUkPartLCompliance,
  calculateCondensationDewPoint,
  type MaterialCode,
  type ElementCategory,
  type HeatFlowDirection,
  type PartLBuildingContext,
} from './building-engine';

export interface Env {
  SETTLEGRID_TOOL_SLUG?: string;
  SETTLEGRID_API_URL?: string;
  SETTLEGRID_ENFORCE_BILLING?: string;
}

const SERVER_NAME = 'building-physics-bng-mcp';
const SERVER_VERSION = '1.0.0';
const SERVER_DESCRIPTION =
  'Deterministic Building Physics & UK Biodiversity Net Gain (BNG) MCP Server — EN ISO 6946 U-values & Combined Method bridging, UK Statutory BNG Metric 4.0 (Area/Hedgerow/Watercourse + 10% rule), MCS MIS 3005-D / BS EN 12831 Heat Pump & Radiator Sizing, UK Part L 2021 Compliance, and EN ISO 13788 Dew Point & Mould Risk. Zero-PII, stateless edge computation.';

const MATERIAL_ENUM = Object.keys(MATERIAL_THERMAL_SPECS) as [MaterialCode, ...MaterialCode[]];
const ELEMENT_ENUM = ['external_wall', 'roof', 'floor', 'party_wall'] as const;
const HEAT_FLOW_ENUM = ['horizontal', 'upwards', 'downwards'] as const;
const BNG_DISTINCTIVENESS_ENUM = ['very_high', 'high', 'medium', 'low', 'very_low'] as const;
const BNG_CONDITION_ENUM = [
  'good',
  'fairly_good',
  'moderate',
  'fairly_poor',
  'poor',
  'condition_na',
] as const;
const BNG_STRATEGIC_ENUM = ['high', 'medium', 'low'] as const;
const BNG_DIFFICULTY_ENUM = ['low', 'medium', 'high', 'very_high'] as const;
const BNG_SPATIAL_ENUM = [
  'within_lpa_or_nca',
  'neighbouring_lpa_or_nca',
  'outside_lpa_and_nca',
] as const;
const PART_L_CONTEXT_ENUM = [
  'new_dwelling',
  'existing_dwelling_extension_or_new_element',
  'new_non_domestic',
] as const;

export const METHOD_PRICING_CENTS: Record<string, number> = {
  calculate_iso6946_u_value: 3,
  calculate_uk_bng_metric: 4,
  calculate_mcs_heat_pump_sizing: 3,
  check_uk_part_l_compliance: 3,
  calculate_condensation_dewpoint: 2,
  list_building_physics_constants: 1,
};

const uValueSchema = z.object({
  elementType: z.enum(ELEMENT_ENUM),
  heatFlowDirection: z.enum(HEAT_FLOW_ENUM).optional(),
  adjacentToUnheatedSpace: z.boolean().optional(),
  customRsi: z.number().nonnegative().optional(),
  customRse: z.number().nonnegative().optional(),
  airGapDeltaU: z.number().nonnegative().optional(),
  fastenersDeltaU: z.number().nonnegative().optional(),
  invertedRoofDeltaU: z.number().nonnegative().optional(),
  layers: z
    .array(
      z.object({
        name: z.string().min(1),
        materialCode: z.enum(MATERIAL_ENUM).optional(),
        thicknessMm: z.number().positive().optional(),
        lambdaWmk: z.number().positive().optional(),
        rValueM2Kw: z.number().nonnegative().optional(),
        bridge: z
          .object({
            label: z.string().optional(),
            fraction: z.number().gt(0).lt(1),
            materialCode: z.enum(MATERIAL_ENUM).optional(),
            lambdaWmk: z.number().positive().optional(),
            rValueM2Kw: z.number().nonnegative().optional(),
          })
          .optional(),
      })
    )
    .min(1),
});

const bngMetricSchema = z.object({
  module: z.enum(['area_habitats', 'hedgerows', 'watercourses']).default('area_habitats'),
  targetNetGainPct: z.number().min(0).max(500).default(10),
  baselineParcels: z
    .array(
      z.object({
        habitatName: z.string().min(1),
        size: z.number().nonnegative(),
        distinctiveness: z.enum(BNG_DISTINCTIVENESS_ENUM),
        condition: z.enum(BNG_CONDITION_ENUM),
        strategicSignificance: z.enum(BNG_STRATEGIC_ENUM),
        retainedSize: z.number().nonnegative().optional(),
        enhancedSize: z.number().nonnegative().optional(),
      })
    )
    .min(1),
  postInterventionParcels: z
    .array(
      z.object({
        habitatName: z.string().min(1),
        interventionType: z.enum(['creation', 'enhancement']),
        locationScope: z.enum(['on_site', 'off_site']),
        size: z.number().nonnegative(),
        baselineDistinctiveness: z.enum(BNG_DISTINCTIVENESS_ENUM).optional(),
        baselineCondition: z.enum(BNG_CONDITION_ENUM).optional(),
        baselineStrategicSignificance: z.enum(BNG_STRATEGIC_ENUM).optional(),
        targetDistinctiveness: z.enum(BNG_DISTINCTIVENESS_ENUM),
        targetCondition: z.enum(BNG_CONDITION_ENUM),
        targetStrategicSignificance: z.enum(BNG_STRATEGIC_ENUM),
        yearsToTargetCondition: z.number().int().min(0).max(100),
        difficulty: z.enum(BNG_DIFFICULTY_ENUM),
        spatialRisk: z.enum(BNG_SPATIAL_ENUM).optional(),
      })
    )
    .default([]),
});

const mcsHeatPumpSchema = z.object({
  externalDesignTempC: z.number().min(-30).max(15).optional(),
  designFlowTempC: z
    .union([z.literal(35), z.literal(45), z.literal(50), z.literal(55)])
    .optional(),
  returnDeltaTc: z.number().positive().max(20).optional(),
  thermalBridgingYValue: z.number().nonnegative().max(0.5).optional(),
  occupantsCount: z.number().int().min(0).max(30).optional(),
  dhwAllowanceKw: z.number().nonnegative().optional(),
  rooms: z
    .array(
      z.object({
        roomName: z.string().min(1),
        roomType: z
          .enum(['living_room', 'bedroom', 'bathroom', 'kitchen', 'hallway', 'other'])
          .optional(),
        internalTempC: z.number().min(10).max(30).optional(),
        floorAreaM2: z.number().positive(),
        ceilingHeightM: z.number().positive(),
        airChangesPerHour: z.number().nonnegative().max(10).optional(),
        elements: z
          .array(
            z.object({
              elementName: z.string().min(1),
              areaM2: z.number().positive(),
              uValueWPerM2K: z.number().nonnegative(),
              adjacentTempC: z.number().optional(),
            })
          )
          .min(1),
      })
    )
    .min(1),
});

const partLSchema = z.object({
  context: z.enum(PART_L_CONTEXT_ENUM).default('new_dwelling'),
  externalWallU: z.number().nonnegative().optional(),
  roofU: z.number().nonnegative().optional(),
  floorU: z.number().nonnegative().optional(),
  partyWallU: z.number().nonnegative().optional(),
  windowU: z.number().nonnegative().optional(),
  opaqueDoorU: z.number().nonnegative().optional(),
  airPermeabilityM3Hm2Pa50: z.number().nonnegative().optional(),
  thermalBridgingYValue: z.number().nonnegative().optional(),
  heatingFlowTempC: z.number().positive().optional(),
});

const condensationSchema = z.object({
  indoorTempC: z.number().min(0).max(40),
  indoorRelativeHumidityPct: z.number().min(1).max(100),
  outdoorTempC: z.number().min(-40).max(35),
  uValueWPerM2K: z.number().positive().optional(),
  fRsi: z.number().min(0).max(1).optional(),
  rsiM2Kw: z.number().positive().optional(),
});

const constantsSchema = z.object({
  topic: z
    .enum(['all', 'materials', 'iso6946_surfaces', 'part_l_2021', 'bng_factors'])
    .optional(),
});

export const MCP_TOOLS = [
  {
    name: 'calculate_iso6946_u_value',
    description:
      'Calculate multi-layer building element thermal transmittance (U-value in W/m2K) under EN ISO 6946:2017, including the Combined Method for thermally bridged layers (timber studs/rafters), surface resistances (Rsi/Rse), Annex F corrections, hygrothermal surface factor f_Rsi (>= 0.75 dwelling mould check), and UK Part L 2021 limiting/notional comparison.',
    inputSchema: {
      type: 'object',
      properties: {
        elementType: {
          type: 'string',
          enum: [...ELEMENT_ENUM],
          description: 'Building element category: external_wall, roof, floor, or party_wall',
        },
        heatFlowDirection: {
          type: 'string',
          enum: [...HEAT_FLOW_ENUM],
          description: 'Optional override (defaults by elementType: horizontal/upwards/downwards)',
        },
        adjacentToUnheatedSpace: { type: 'boolean', description: 'Use internal Rse for unheated adjacent space' },
        layers: {
          type: 'array',
          description: 'Layers from inside to outside (specify materialCode or lambdaWmk + thicknessMm, or explicit rValueM2Kw).',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              materialCode: { type: 'string', enum: [...MATERIAL_ENUM] },
              thicknessMm: { type: 'number', description: 'Layer thickness in mm' },
              lambdaWmk: { type: 'number', description: 'Thermal conductivity in W/(m·K)' },
              rValueM2Kw: { type: 'number', description: 'Direct thermal resistance in m2K/W (e.g. air cavity)' },
              bridge: {
                type: 'object',
                description: 'Optional repeating thermal bridge within layer (e.g. timber stud fraction 0.15)',
                properties: {
                  label: { type: 'string' },
                  fraction: { type: 'number', description: 'Area fraction (0 < f < 1)' },
                  materialCode: { type: 'string', enum: [...MATERIAL_ENUM] },
                  lambdaWmk: { type: 'number' },
                  rValueM2Kw: { type: 'number' },
                },
                required: ['fraction'],
              },
            },
            required: ['name'],
          },
        },
        airGapDeltaU: { type: 'number', description: 'Optional Annex F air gap correction (W/m2K)' },
        fastenersDeltaU: { type: 'number', description: 'Optional Annex F mechanical fasteners correction (W/m2K)' },
        invertedRoofDeltaU: { type: 'number', description: 'Optional Annex F inverted roof drainage correction (W/m2K)' },
      },
      required: ['elementType', 'layers'],
    },
  },
  {
    name: 'calculate_uk_bng_metric',
    description:
      'Calculate UK Statutory Biodiversity Net Gain (BNG Metric 4.0 / Environment Act 2021 Schedule 7A) habitat units across baseline, retained, created, and enhanced parcels with statutory distinctiveness, condition, strategic significance, time-to-target (3.5% compound discount), difficulty, and spatial risk multipliers, plus 10% net gain & trading rules check.',
    inputSchema: {
      type: 'object',
      properties: {
        module: {
          type: 'string',
          enum: ['area_habitats', 'hedgerows', 'watercourses'],
          description: 'BNG Metric module (default area_habitats)',
        },
        targetNetGainPct: { type: 'number', description: 'Target net gain percentage (statutory default 10)' },
        baselineParcels: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              habitatName: { type: 'string' },
              size: { type: 'number', description: 'Area in hectares (ha) or length in km' },
              distinctiveness: { type: 'string', enum: [...BNG_DISTINCTIVENESS_ENUM] },
              condition: { type: 'string', enum: [...BNG_CONDITION_ENUM] },
              strategicSignificance: { type: 'string', enum: [...BNG_STRATEGIC_ENUM] },
              retainedSize: { type: 'number' },
              enhancedSize: { type: 'number' },
            },
            required: ['habitatName', 'size', 'distinctiveness', 'condition', 'strategicSignificance'],
          },
        },
        postInterventionParcels: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              habitatName: { type: 'string' },
              interventionType: { type: 'string', enum: ['creation', 'enhancement'] },
              locationScope: { type: 'string', enum: ['on_site', 'off_site'] },
              size: { type: 'number' },
              baselineDistinctiveness: { type: 'string', enum: [...BNG_DISTINCTIVENESS_ENUM] },
              baselineCondition: { type: 'string', enum: [...BNG_CONDITION_ENUM] },
              baselineStrategicSignificance: { type: 'string', enum: [...BNG_STRATEGIC_ENUM] },
              targetDistinctiveness: { type: 'string', enum: [...BNG_DISTINCTIVENESS_ENUM] },
              targetCondition: { type: 'string', enum: [...BNG_CONDITION_ENUM] },
              targetStrategicSignificance: { type: 'string', enum: [...BNG_STRATEGIC_ENUM] },
              yearsToTargetCondition: { type: 'integer' },
              difficulty: { type: 'string', enum: [...BNG_DIFFICULTY_ENUM] },
              spatialRisk: { type: 'string', enum: [...BNG_SPATIAL_ENUM] },
            },
            required: [
              'habitatName',
              'interventionType',
              'locationScope',
              'size',
              'targetDistinctiveness',
              'targetCondition',
              'targetStrategicSignificance',
              'yearsToTargetCondition',
              'difficulty',
            ],
          },
        },
      },
      required: ['baselineParcels'],
    },
  },
  {
    name: 'calculate_mcs_heat_pump_sizing',
    description:
      'Perform BS EN 12831 / MCS MIS 3005-D room-by-room fabric, thermal bridging, and ventilation heat loss calculations, outputting peak space + DHW design load (kW), recommended heat pump nominal capacity, EN 442 ΔT50 radiator oversizing multipliers, and estimated SCOP at 35°C/45°C/50°C/55°C flow temperatures.',
    inputSchema: {
      type: 'object',
      properties: {
        externalDesignTempC: { type: 'number', description: 'External design temperature in °C (default -3.0)' },
        designFlowTempC: { type: 'number', enum: [35, 45, 50, 55], description: 'Heat pump design flow temperature in °C (default 45)' },
        returnDeltaTc: { type: 'number', description: 'Flow-to-return ΔT in K (default 5)' },
        thermalBridgingYValue: { type: 'number', description: 'Thermal bridging y-value in W/m2K (default 0.08)' },
        occupantsCount: { type: 'integer', description: 'Optional occupants count for MCS DHW allowance (0.25 kW/person)' },
        dhwAllowanceKw: { type: 'number', description: 'Optional explicit DHW allowance in kW' },
        rooms: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              roomName: { type: 'string' },
              roomType: {
                type: 'string',
                enum: ['living_room', 'bedroom', 'bathroom', 'kitchen', 'hallway', 'other'],
              },
              internalTempC: { type: 'number' },
              floorAreaM2: { type: 'number' },
              ceilingHeightM: { type: 'number' },
              airChangesPerHour: { type: 'number' },
              elements: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    elementName: { type: 'string' },
                    areaM2: { type: 'number' },
                    uValueWPerM2K: { type: 'number' },
                    adjacentTempC: { type: 'number' },
                  },
                  required: ['elementName', 'areaM2', 'uValueWPerM2K'],
                },
              },
            },
            required: ['roomName', 'floorAreaM2', 'ceilingHeightM', 'elements'],
          },
        },
      },
      required: ['rooms'],
    },
  },
  {
    name: 'check_uk_part_l_compliance',
    description:
      'Audit a building specification against UK Building Regulations Approved Document L (2021 Edition, England — new dwellings, extensions/existing dwellings, or new non-domestic): limiting & notional U-values, air permeability (@50 Pa), thermal bridging y-value, and 55°C max wet heating flow temperature.',
    inputSchema: {
      type: 'object',
      properties: {
        context: {
          type: 'string',
          enum: [...PART_L_CONTEXT_ENUM],
          description: 'Regulatory context (default new_dwelling)',
        },
        externalWallU: { type: 'number' },
        roofU: { type: 'number' },
        floorU: { type: 'number' },
        partyWallU: { type: 'number' },
        windowU: { type: 'number' },
        opaqueDoorU: { type: 'number' },
        airPermeabilityM3Hm2Pa50: { type: 'number', description: 'm3/(h·m2) at 50 Pa' },
        thermalBridgingYValue: { type: 'number', description: 'y-value in W/m2K' },
        heatingFlowTempC: { type: 'number', description: 'Max design wet heating flow temperature (°C)' },
      },
      required: ['context'],
    },
  },
  {
    name: 'calculate_condensation_dewpoint',
    description:
      'Calculate EN ISO 13788 / BS 5250 psychrometric dew point temperature, internal surface temperature (T_si), internal surface relative humidity (RH_si), and critical f_Rsi thresholds to prevent mould growth (RH_si < 80%) and surface condensation.',
    inputSchema: {
      type: 'object',
      properties: {
        indoorTempC: { type: 'number', description: 'Indoor air temperature (°C)' },
        indoorRelativeHumidityPct: { type: 'number', description: 'Indoor relative humidity (%)' },
        outdoorTempC: { type: 'number', description: 'Outdoor air temperature (°C)' },
        uValueWPerM2K: { type: 'number', description: 'Element U-value (optional if fRsi provided)' },
        fRsi: { type: 'number', description: 'Surface temperature factor 0-1 (optional if uValueWPerM2K provided)' },
        rsiM2Kw: { type: 'number', description: 'Internal surface resistance (default 0.25 m2K/W per ISO 13788)' },
      },
      required: ['indoorTempC', 'indoorRelativeHumidityPct', 'outdoorTempC'],
    },
  },
  {
    name: 'list_building_physics_constants',
    description:
      'List verified reference datasets used by this server: CIBSE/ISO 10456 material thermal conductivities (lambda), EN ISO 6946 surface resistances (Rsi/Rse), UK Part L 2021 limiting & notional values, and UK Statutory BNG Metric multipliers.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: ['all', 'materials', 'iso6946_surfaces', 'part_l_2021', 'bng_factors'],
          description: 'Filter reference dataset (default all)',
        },
      },
    },
  },
] as const;

function executeTool(name: string, args: unknown): unknown {
  switch (name) {
    case 'calculate_iso6946_u_value': {
      const parsed = uValueSchema.parse(args);
      return calculateIso6946UValue({
        ...parsed,
        elementType: parsed.elementType as ElementCategory,
        heatFlowDirection: parsed.heatFlowDirection as HeatFlowDirection | undefined,
      });
    }
    case 'calculate_uk_bng_metric': {
      const parsed = bngMetricSchema.parse(args);
      return calculateUkBngMetric(parsed);
    }
    case 'calculate_mcs_heat_pump_sizing': {
      const parsed = mcsHeatPumpSchema.parse(args);
      return calculateMcsHeatPumpSizing(parsed);
    }
    case 'check_uk_part_l_compliance': {
      const parsed = partLSchema.parse(args);
      return checkUkPartLCompliance({
        ...parsed,
        context: parsed.context as PartLBuildingContext,
      });
    }
    case 'calculate_condensation_dewpoint': {
      const parsed = condensationSchema.parse(args);
      return calculateCondensationDewPoint(parsed);
    }
    case 'list_building_physics_constants': {
      const parsed = constantsSchema.parse(args ?? {});
      const topic = parsed.topic ?? 'all';
      return {
        topic,
        ...(topic === 'all' || topic === 'materials'
          ? { materials: Object.values(MATERIAL_THERMAL_SPECS) }
          : {}),
        ...(topic === 'all' || topic === 'iso6946_surfaces'
          ? { iso6946SurfaceResistances: ISO6946_SURFACE_RESISTANCES }
          : {}),
        ...(topic === 'all' || topic === 'part_l_2021'
          ? { partL2021Limits: PART_L_2021_LIMITS }
          : {}),
        ...(topic === 'all' || topic === 'bng_factors'
          ? { bngStatutoryFactors: BNG_STATUTORY_FACTORS }
          : {}),
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function getPricingConfig() {
  return {
    model: 'per-invocation' as const,
    defaultCostCents: 3,
    currencyCode: 'USD',
    methods: Object.fromEntries(
      Object.entries(METHOD_PRICING_CENTS).map(([k, v]) => [k, { costCents: v }])
    ),
  };
}

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key, Mcp-Session-Id',
  };
}

function jsonRpcSuccess(id: string | number | null, result: unknown): Response {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id, result }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...corsHeaders() },
    }
  );
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  status = 200,
  data?: unknown
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }),
    {
      status,
      headers: { 'Content-Type': 'application/json', ...corsHeaders() },
    }
  );
}

function renderLandingHtml(origin: string, toolSlug: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Building Physics & UK BNG Metric MCP — ISO 6946 · BNG 4.0 · MCS · Part L</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230c231c'/%3E%3Cpath d='M14 34L32 16l18 18v16H14V34z' fill='none' stroke='%2334d399' stroke-width='3.5' stroke-linejoin='round'/%3E%3Cpath d='M25 50V37h14v13' fill='none' stroke='%2334d399' stroke-width='3.5' stroke-linejoin='round'/%3E%3Ccircle cx='46' cy='20' r='5' fill='%23fbbf24'/%3E%3C/svg%3E" />
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #071712; color: #e2e8f0; max-width: 840px; margin: 40px auto; padding: 0 20px; line-height: 1.6; }
    h1 { color: #34d399; margin-bottom: 4px; }
    .badge { display: inline-block; background: #0d2b22; border: 1px solid #166534; color: #6ee7b7; padding: 3px 10px; border-radius: 999px; font-size: 12px; margin-right: 6px; }
    pre { background: #0a2019; border: 1px solid #14532d; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    th, td { text-align: left; padding: 10px; border-bottom: 1px solid #14532d; font-size: 14px; }
    th { color: #6ee7b7; }
    a { color: #34d399; }
  </style>
</head>
<body>
  <h1>Building Physics &amp; UK BNG Metric MCP Server</h1>
  <p>
    <span class="badge">Streamable HTTP MCP</span>
    <span class="badge">Zero-PII</span>
    <span class="badge">SettleGrid Monetized</span>
    <span class="badge">EN ISO 6946 · UK BNG 4.0 · MCS 3005-D · Part L</span>
  </p>
  <p>${SERVER_DESCRIPTION}</p>
  <h2>Endpoints</h2>
  <ul>
    <li><strong>MCP Endpoint:</strong> <code>${origin}/mcp</code> (POST JSON-RPC 2.0)</li>
    <li><strong>Server Card:</strong> <a href="${origin}/.well-known/mcp-server">${origin}/.well-known/mcp-server</a></li>
    <li><strong>Health:</strong> <a href="${origin}/health">${origin}/health</a></li>
    <li><strong>Billing &amp; API Keys:</strong> <a href="https://settlegrid.ai/tools/${toolSlug}">SettleGrid (${toolSlug})</a></li>
  </ul>
  <h2>Tools &amp; Per-Call Pricing</h2>
  <table>
    <thead><tr><th>Tool</th><th>Price</th><th>Standard</th></tr></thead>
    <tbody>
      <tr><td><code>calculate_iso6946_u_value</code></td><td>$0.03</td><td>EN ISO 6946:2017 Combined Method + f_Rsi</td></tr>
      <tr><td><code>calculate_uk_bng_metric</code></td><td>$0.04</td><td>UK Statutory BNG Metric 4.0 (Environment Act 2021)</td></tr>
      <tr><td><code>calculate_mcs_heat_pump_sizing</code></td><td>$0.03</td><td>MCS MIS 3005-D / BS EN 12831 + Radiator ΔT50</td></tr>
      <tr><td><code>check_uk_part_l_compliance</code></td><td>$0.03</td><td>UK Approved Document L (2021) Vol 1 &amp; Vol 2</td></tr>
      <tr><td><code>calculate_condensation_dewpoint</code></td><td>$0.02</td><td>EN ISO 13788 / BS 5250 Mould &amp; Dew Point</td></tr>
      <tr><td><code>list_building_physics_constants</code></td><td>$0.01</td><td>CIBSE / ISO 10456 / Part L / BNG Reference Tables</td></tr>
    </tbody>
  </table>
  <h2>Connect from Claude Desktop / Cursor / Cline</h2>
  <pre>{
  "mcpServers": {
    "building-physics-bng": {
      "type": "http",
      "url": "${origin}/mcp",
      "headers": {
        "Authorization": "Bearer sg_live_YOUR_SETTLEGRID_KEY"
      }
    }
  }
}</pre>
</body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const toolSlug = env.SETTLEGRID_TOOL_SLUG || SERVER_NAME;
    const apiUrl = env.SETTLEGRID_API_URL || 'https://settlegrid.ai';
    const enforceBilling = (env.SETTLEGRID_ENFORCE_BILLING ?? 'true').toLowerCase() === 'true';

    if (request.method === 'GET' && url.pathname === '/') {
      return new Response(renderLandingHtml(url.origin, toolSlug), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders() },
      });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return new Response(
        JSON.stringify({
          status: 'ok',
          server: SERVER_NAME,
          version: SERVER_VERSION,
          toolSlug,
          toolsCount: MCP_TOOLS.length,
          billingEnforced: enforceBilling,
          zeroPii: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ...corsHeaders() } }
      );
    }

    if (request.method === 'GET' && url.pathname === '/.well-known/mcp-server') {
      const card = generateServerCard({
        name: SERVER_NAME,
        version: SERVER_VERSION,
        description: SERVER_DESCRIPTION,
        tools: MCP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema as unknown as Record<string, unknown>,
        })),
        toolSlug,
        pricing: getPricingConfig(),
      });
      return new Response(JSON.stringify(card, null, 2), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...corsHeaders() },
      });
    }

    if (request.method === 'POST' && (url.pathname === '/mcp' || url.pathname === '/')) {
      let body: {
        jsonrpc?: string;
        id?: string | number | null;
        method?: string;
        params?: Record<string, unknown>;
      };

      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonRpcError(null, -32700, 'Parse error: invalid JSON body', 400);
      }

      const id = body.id ?? null;
      const method = body.method;

      if (method === 'initialize') {
        const paymentCapability = createPaymentCapability({
          toolSlug,
          pricing: getPricingConfig(),
        });
        return jsonRpcSuccess(id, {
          protocolVersion: '2025-03-26',
          capabilities: {
            tools: { listChanged: false },
            experimental: {
              payment: paymentCapability,
            },
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
        });
      }

      if (method === 'notifications/initialized') {
        return new Response(null, { status: 202, headers: corsHeaders() });
      }

      if (method === 'ping') {
        return jsonRpcSuccess(id, {});
      }

      if (method === 'tools/list') {
        return jsonRpcSuccess(id, { tools: MCP_TOOLS });
      }

      if (method === 'tools/call') {
        const params = body.params ?? {};
        const toolName = typeof params.name === 'string' ? params.name : '';
        const toolArgs = params.arguments ?? {};
        const meta =
          params._meta && typeof params._meta === 'object'
            ? (params._meta as Record<string, unknown>)
            : undefined;

        if (!(toolName in METHOD_PRICING_CENTS)) {
          return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
        }

        let billingReceipt: Record<string, unknown> | undefined;
        if (enforceBilling) {
          const headersObj: Record<string, string> = {};
          request.headers.forEach((v, k) => {
            headersObj[k.toLowerCase()] = v;
          });
          const apiKey = extractApiKey(headersObj, meta);

          if (!apiKey) {
            const resp402 = buildMultiProtocol402({
              resource: {
                url: request.url,
                description: `Invoke ${toolName} on ${SERVER_NAME}`,
                mimeType: 'application/json',
              },
              acceptedProtocols: ['mcp'],
              pricing: getPricingConfig(),
              method: toolName,
            });
            const headers = new Headers(resp402.headers);
            for (const [k, v] of Object.entries(corsHeaders())) headers.set(k, v);
            return new Response(resp402.body, { status: 402, headers });
          }

          try {
            const sg = settlegrid.init({
              toolSlug,
              apiUrl,
              pricing: getPricingConfig(),
            });
            await sg.validateKey(apiKey);
            const meterRes = await sg.meter(apiKey, toolName);
            billingReceipt = {
              billed: meterRes.success,
              costCents: meterRes.costCents,
              remainingBalanceCents: meterRes.remainingBalanceCents,
            };
          } catch (err) {
            if (err instanceof InsufficientCreditsError) {
              return jsonRpcError(id, -32002, `Payment required: ${err.message}`, 402);
            }
            if (err instanceof InvalidKeyError) {
              return jsonRpcError(id, -32001, `Unauthorized: ${err.message}`, 401);
            }
            if (err instanceof RateLimitedError) {
              return jsonRpcError(id, -32003, `Rate limited: ${err.message}`, 429);
            }
            if (err instanceof ToolDisabledError || err instanceof ToolNotFoundError) {
              return jsonRpcError(id, -32004, `Billing configuration error: ${err.message}`, 503);
            }
            const msg = err instanceof Error ? err.message : 'Billing service unavailable';
            return jsonRpcError(id, -32005, `SettleGrid billing error: ${msg}`, 503);
          }
        }

        try {
          const result = executeTool(toolName, toolArgs);
          return jsonRpcSuccess(id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(result, null, 2),
              },
            ],
            ...(billingReceipt ? { _meta: { settlegrid: billingReceipt } } : {}),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Tool execution error';
          return jsonRpcError(id, -32602, msg);
        }
      }

      return jsonRpcError(id, -32601, `Method not found: ${String(method)}`);
    }

    return new Response('Not Found', { status: 404, headers: corsHeaders() });
  },
};
