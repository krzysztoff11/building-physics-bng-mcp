/**
 * Deterministic Building Physics & UK Biodiversity Net Gain (BNG) Engine
 * Standards covered:
 * - EN ISO 6946:2017 — Building components and building elements: Thermal resistance and thermal transmittance (U-value, Combined Method, f_Rsi)
 * - UK Statutory Biodiversity Metric (BNG Metric 4.0, Environment Act 2021 Schedule 7A) — Area, Hedgerow & Watercourse units, 10% net gain & trading rules
 * - MCS MIS 3005-D / BS EN 12831 — Steady-state room/dwelling heat loss, radiator ΔT50 oversizing factor & heat pump capacity sizing
 * - UK Approved Document L (2021 England, Vol 1 & Vol 2) — Limiting U-values, air permeability, thermal bridging & 55°C low-temp heating check
 * - EN ISO 13788 / BS 5250 — Hygrothermal dew point, internal surface temperature, mould threshold (RH_si <= 80%) & critical f_Rsi
 *
 * Zero-PII, pure stateless math (< 2 ms CPU time).
 */

export function round(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

// ============================================================================
// 1. MATERIAL THERMAL CONDUCTIVITIES & EN ISO 6946 CONSTANTS
// ============================================================================

export type MaterialCode =
  | 'BRICK_OUTER_LEAF'
  | 'BRICK_INNER_LEAF'
  | 'AERATED_CONCRETE_BLOCK'
  | 'DENSE_CONCRETE_BLOCK'
  | 'REINFORCED_CONCRETE'
  | 'PLASTERBOARD_GYPSUM'
  | 'GYPSUM_PLASTER'
  | 'MINERAL_WOOL_BATT'
  | 'PIR_FOAM_BOARD'
  | 'PHENOLIC_FOAM'
  | 'EPS_EXPANDED_POLYSTYRENE'
  | 'XPS_EXTRUDED_POLYSTYRENE'
  | 'WOOD_FIBRE_INSULATION'
  | 'SOFTWOOD_TIMBER'
  | 'AIR_CAVITY_UNVENTILATED_25MM'
  | 'AIR_CAVITY_UNVENTILATED_50MM'
  | 'OSB_SHEATHING'
  | 'CEMENT_SCREED';

export interface MaterialSpec {
  code: MaterialCode;
  name: string;
  category: 'masonry' | 'insulation' | 'timber' | 'lining' | 'air_cavity';
  lambdaWmk: number | null;
  defaultRValueM2Kw: number | null;
  source: string;
}

export const MATERIAL_THERMAL_SPECS: Record<MaterialCode, MaterialSpec> = {
  BRICK_OUTER_LEAF: {
    code: 'BRICK_OUTER_LEAF',
    name: 'Clay Brickwork (Outer Leaf, exposed)',
    category: 'masonry',
    lambdaWmk: 0.77,
    defaultRValueM2Kw: null,
    source: 'CIBSE Guide A / BS EN ISO 10456',
  },
  BRICK_INNER_LEAF: {
    code: 'BRICK_INNER_LEAF',
    name: 'Clay Brickwork (Inner Leaf, protected)',
    category: 'masonry',
    lambdaWmk: 0.56,
    defaultRValueM2Kw: null,
    source: 'CIBSE Guide A / BS EN ISO 10456',
  },
  AERATED_CONCRETE_BLOCK: {
    code: 'AERATED_CONCRETE_BLOCK',
    name: 'Autoclaved Aerated Concrete Block (AAC, ~470 kg/m3)',
    category: 'masonry',
    lambdaWmk: 0.11,
    defaultRValueM2Kw: null,
    source: 'CIBSE Guide A Table 3.43',
  },
  DENSE_CONCRETE_BLOCK: {
    code: 'DENSE_CONCRETE_BLOCK',
    name: 'Dense Aggregate Concrete Block (~2000 kg/m3)',
    category: 'masonry',
    lambdaWmk: 1.13,
    defaultRValueM2Kw: null,
    source: 'CIBSE Guide A Table 3.43',
  },
  REINFORCED_CONCRETE: {
    code: 'REINFORCED_CONCRETE',
    name: 'Reinforced Concrete (2% steel)',
    category: 'masonry',
    lambdaWmk: 2.3,
    defaultRValueM2Kw: null,
    source: 'BS EN ISO 10456',
  },
  PLASTERBOARD_GYPSUM: {
    code: 'PLASTERBOARD_GYPSUM',
    name: 'Gypsum Plasterboard (standard wallboard)',
    category: 'lining',
    lambdaWmk: 0.21,
    defaultRValueM2Kw: null,
    source: 'BS EN ISO 10456',
  },
  GYPSUM_PLASTER: {
    code: 'GYPSUM_PLASTER',
    name: 'Gypsum Plaster (dense skim / backing)',
    category: 'lining',
    lambdaWmk: 0.57,
    defaultRValueM2Kw: null,
    source: 'CIBSE Guide A',
  },
  MINERAL_WOOL_BATT: {
    code: 'MINERAL_WOOL_BATT',
    name: 'Mineral / Glass Wool Quilt or Batt',
    category: 'insulation',
    lambdaWmk: 0.035,
    defaultRValueM2Kw: null,
    source: 'BS EN 13162',
  },
  PIR_FOAM_BOARD: {
    code: 'PIR_FOAM_BOARD',
    name: 'PIR / PUR Rigid Foam Board (foil-faced)',
    category: 'insulation',
    lambdaWmk: 0.022,
    defaultRValueM2Kw: null,
    source: 'BS EN 13165',
  },
  PHENOLIC_FOAM: {
    code: 'PHENOLIC_FOAM',
    name: 'Phenolic Foam Insulation Board',
    category: 'insulation',
    lambdaWmk: 0.018,
    defaultRValueM2Kw: null,
    source: 'BS EN 13166',
  },
  EPS_EXPANDED_POLYSTYRENE: {
    code: 'EPS_EXPANDED_POLYSTYRENE',
    name: 'Expanded Polystyrene (EPS 70 / Graphite)',
    category: 'insulation',
    lambdaWmk: 0.032,
    defaultRValueM2Kw: null,
    source: 'BS EN 13163',
  },
  XPS_EXTRUDED_POLYSTYRENE: {
    code: 'XPS_EXTRUDED_POLYSTYRENE',
    name: 'Extruded Polystyrene (XPS, inverted roof / perimeter)',
    category: 'insulation',
    lambdaWmk: 0.034,
    defaultRValueM2Kw: null,
    source: 'BS EN 13164',
  },
  WOOD_FIBRE_INSULATION: {
    code: 'WOOD_FIBRE_INSULATION',
    name: 'Wood Fibre Insulation Board',
    category: 'insulation',
    lambdaWmk: 0.038,
    defaultRValueM2Kw: null,
    source: 'BS EN 13171',
  },
  SOFTWOOD_TIMBER: {
    code: 'SOFTWOOD_TIMBER',
    name: 'Softwood Structural Timber (studs / rafters, ~500 kg/m3)',
    category: 'timber',
    lambdaWmk: 0.13,
    defaultRValueM2Kw: null,
    source: 'BS EN ISO 10456',
  },
  OSB_SHEATHING: {
    code: 'OSB_SHEATHING',
    name: 'Oriented Strand Board (OSB/3)',
    category: 'timber',
    lambdaWmk: 0.13,
    defaultRValueM2Kw: null,
    source: 'BS EN 13986',
  },
  CEMENT_SCREED: {
    code: 'CEMENT_SCREED',
    name: 'Cement / Sand Floor Screed (~1800 kg/m3)',
    category: 'masonry',
    lambdaWmk: 1.15,
    defaultRValueM2Kw: null,
    source: 'CIBSE Guide A',
  },
  AIR_CAVITY_UNVENTILATED_25MM: {
    code: 'AIR_CAVITY_UNVENTILATED_25MM',
    name: 'Unventilated Air Cavity 25 mm (horizontal heat flow, high emissivity)',
    category: 'air_cavity',
    lambdaWmk: null,
    defaultRValueM2Kw: 0.18,
    source: 'EN ISO 6946:2017 Table 2',
  },
  AIR_CAVITY_UNVENTILATED_50MM: {
    code: 'AIR_CAVITY_UNVENTILATED_50MM',
    name: 'Unventilated Air Cavity 50 mm (horizontal heat flow, high emissivity)',
    category: 'air_cavity',
    lambdaWmk: null,
    defaultRValueM2Kw: 0.18,
    source: 'EN ISO 6946:2017 Table 2',
  },
};

export type HeatFlowDirection = 'horizontal' | 'upwards' | 'downwards';
export type ElementCategory = 'external_wall' | 'roof' | 'floor' | 'party_wall';

export const ISO6946_SURFACE_RESISTANCES: Record<
  HeatFlowDirection,
  { rsi: number; rseExternal: number; rseUnheated: number }
> = {
  horizontal: { rsi: 0.13, rseExternal: 0.04, rseUnheated: 0.13 },
  upwards: { rsi: 0.1, rseExternal: 0.04, rseUnheated: 0.1 },
  downwards: { rsi: 0.17, rseExternal: 0.04, rseUnheated: 0.17 },
};

export const PART_L_2021_LIMITS = {
  new_dwelling: {
    external_wall: { limitingU: 0.26, notionalU: 0.18 },
    roof: { limitingU: 0.16, notionalU: 0.11 },
    floor: { limitingU: 0.18, notionalU: 0.13 },
    party_wall: { limitingU: 0.2, notionalU: 0.0 },
    window: { limitingU: 1.6, notionalU: 1.2 },
    opaque_door: { limitingU: 1.6, notionalU: 1.0 },
    air_permeability_m3_h_m2: { limiting: 8.0, notional: 5.0 },
    thermal_bridging_y: { notional: 0.05, defaultUnaccredited: 0.15 },
    max_flow_temp_c: 55,
  },
  existing_dwelling_extension_or_new_element: {
    external_wall: { limitingU: 0.18, notionalU: 0.18 },
    roof: { limitingU: 0.15, notionalU: 0.15 },
    floor: { limitingU: 0.18, notionalU: 0.18 },
    party_wall: { limitingU: 0.2, notionalU: 0.0 },
    window: { limitingU: 1.4, notionalU: 1.4 },
    opaque_door: { limitingU: 1.4, notionalU: 1.4 },
    air_permeability_m3_h_m2: { limiting: 8.0, notional: 5.0 },
    thermal_bridging_y: { notional: 0.05, defaultUnaccredited: 0.15 },
    max_flow_temp_c: 55,
  },
  new_non_domestic: {
    external_wall: { limitingU: 0.26, notionalU: 0.18 },
    roof: { limitingU: 0.18, notionalU: 0.15 },
    floor: { limitingU: 0.18, notionalU: 0.15 },
    party_wall: { limitingU: 0.2, notionalU: 0.0 },
    window: { limitingU: 1.6, notionalU: 1.4 },
    opaque_door: { limitingU: 1.6, notionalU: 1.4 },
    air_permeability_m3_h_m2: { limiting: 8.0, notional: 3.0 },
    thermal_bridging_y: { notional: 0.05, defaultUnaccredited: 0.15 },
    max_flow_temp_c: 55,
  },
} as const;

// ============================================================================
// 2. EN ISO 6946 U-VALUE & COMBINED METHOD ENGINE
// ============================================================================

export interface UValueLayerInput {
  name: string;
  materialCode?: MaterialCode;
  thicknessMm?: number;
  lambdaWmk?: number;
  rValueM2Kw?: number;
  /** Optional thermal bridge within the same layer (EN ISO 6946 Section 6.7 Combined Method) */
  bridge?: {
    label?: string;
    fraction: number; // e.g. 0.15 for 15% timber studs
    materialCode?: MaterialCode;
    lambdaWmk?: number;
    rValueM2Kw?: number;
  };
}

export interface UValueInput {
  elementType: ElementCategory;
  heatFlowDirection?: HeatFlowDirection;
  adjacentToUnheatedSpace?: boolean;
  /** Optional custom surface resistances */
  customRsi?: number;
  customRse?: number;
  layers: UValueLayerInput[];
  /** EN ISO 6946 Annex F corrections (W/m2K) */
  airGapDeltaU?: number;
  fastenersDeltaU?: number;
  invertedRoofDeltaU?: number;
}

function resolveLayerResistance(
  layerName: string,
  thicknessMm?: number,
  lambdaWmk?: number,
  materialCode?: MaterialCode,
  rValueM2Kw?: number
): { r: number; resolvedLambda: number | null; source: string } {
  if (rValueM2Kw !== undefined) {
    if (rValueM2Kw < 0) throw new Error(`Negative R-value on layer "${layerName}"`);
    return { r: rValueM2Kw, resolvedLambda: null, source: 'explicit_r_value' };
  }

  let lambda = lambdaWmk;
  let source = 'explicit_lambda';
  if (materialCode) {
    const spec = MATERIAL_THERMAL_SPECS[materialCode];
    if (spec.defaultRValueM2Kw !== null) {
      return { r: spec.defaultRValueM2Kw, resolvedLambda: null, source: spec.source };
    }
    if (lambda === undefined && spec.lambdaWmk !== null) {
      lambda = spec.lambdaWmk;
      source = spec.source;
    }
  }

  if (thicknessMm === undefined || thicknessMm <= 0) {
    throw new Error(`Layer "${layerName}" requires positive thicknessMm when rValueM2Kw is not provided`);
  }
  if (lambda === undefined || lambda <= 0) {
    throw new Error(`Layer "${layerName}" requires positive lambdaWmk or materialCode`);
  }

  return {
    r: thicknessMm / 1000 / lambda,
    resolvedLambda: lambda,
    source,
  };
}

export function calculateIso6946UValue(input: UValueInput) {
  const defaultDir: HeatFlowDirection =
    input.elementType === 'roof'
      ? 'upwards'
      : input.elementType === 'floor'
        ? 'downwards'
        : 'horizontal';
  const dir = input.heatFlowDirection ?? defaultDir;
  const surf = ISO6946_SURFACE_RESISTANCES[dir];
  const rsi = input.customRsi ?? surf.rsi;
  const rse =
    input.customRse ?? (input.adjacentToUnheatedSpace ? surf.rseUnheated : surf.rseExternal);

  type PathBranch = { fraction: number; r: number; label: string };
  const layerBranches: PathBranch[][] = [];
  const layerBreakdown: Array<{
    name: string;
    thicknessMm: number | null;
    primaryResistanceM2Kw: number;
    equivalentResistanceM2Kw: number;
    bridged: boolean;
    bridgeFraction: number;
    lambdaWmk: number | null;
    source: string;
  }> = [];

  let bridgedCount = 0;

  for (const layer of input.layers) {
    const primary = resolveLayerResistance(
      layer.name,
      layer.thicknessMm,
      layer.lambdaWmk,
      layer.materialCode,
      layer.rValueM2Kw
    );

    if (layer.bridge && layer.bridge.fraction > 0 && layer.bridge.fraction < 1) {
      bridgedCount++;
      if (bridgedCount > 4) {
        throw new Error('At most 4 inhomogeneous bridged layers are supported in one assembly');
      }
      const b = layer.bridge;
      const bridgeRes = resolveLayerResistance(
        `${layer.name} (${b.label ?? 'bridge'})`,
        layer.thicknessMm,
        b.lambdaWmk,
        b.materialCode,
        b.rValueM2Kw
      );
      const fMain = 1 - b.fraction;
      const rEq = 1 / (fMain / primary.r + b.fraction / bridgeRes.r);

      layerBranches.push([
        { fraction: fMain, r: primary.r, label: layer.name },
        { fraction: b.fraction, r: bridgeRes.r, label: b.label ?? 'bridge' },
      ]);

      layerBreakdown.push({
        name: layer.name,
        thicknessMm: layer.thicknessMm ?? null,
        primaryResistanceM2Kw: round(primary.r, 4),
        equivalentResistanceM2Kw: round(rEq, 4),
        bridged: true,
        bridgeFraction: round(b.fraction, 4),
        lambdaWmk: primary.resolvedLambda,
        source: primary.source,
      });
    } else {
      layerBranches.push([{ fraction: 1, r: primary.r, label: layer.name }]);
      layerBreakdown.push({
        name: layer.name,
        thicknessMm: layer.thicknessMm ?? null,
        primaryResistanceM2Kw: round(primary.r, 4),
        equivalentResistanceM2Kw: round(primary.r, 4),
        bridged: false,
        bridgeFraction: 0,
        lambdaWmk: primary.resolvedLambda,
        source: primary.source,
      });
    }
  }

  // Lower resistance limit: sum of equivalent per-layer resistances + Rsi + Rse
  const rLayersLower = layerBreakdown.reduce((acc, l) => acc + l.equivalentResistanceM2Kw, 0);
  const rTotalLower = rsi + rLayersLower + rse;

  // Upper resistance limit: parallel heat flow paths across Cartesian product of bridged layers
  let paths: Array<{ fraction: number; rSum: number }> = [{ fraction: 1, rSum: 0 }];
  for (const branches of layerBranches) {
    if (branches.length === 1) {
      for (const p of paths) p.rSum += branches[0].r;
    } else {
      const next: Array<{ fraction: number; rSum: number }> = [];
      for (const p of paths) {
        for (const br of branches) {
          next.push({ fraction: p.fraction * br.fraction, rSum: p.rSum + br.r });
        }
      }
      paths = next;
    }
  }

  const uUpperPaths = paths.reduce((acc, p) => acc + p.fraction / (rsi + p.rSum + rse), 0);
  const rTotalUpper = 1 / uUpperPaths;
  const rTotalCombined = (rTotalUpper + rTotalLower) / 2;

  const hasBridging = bridgedCount > 0;
  const uUncorrected = 1 / rTotalCombined;
  const deltaU =
    (input.airGapDeltaU ?? 0) + (input.fastenersDeltaU ?? 0) + (input.invertedRoofDeltaU ?? 0);
  const uCorrected = uUncorrected + deltaU;

  // Surface temperature factor f_Rsi (BS 5250 / UK Approved Document C threshold >= 0.75 for dwellings)
  const fRsi = Math.max(0, 1 - rsi * uCorrected);

  // UK Part L 2021 reference check
  const partLRef = PART_L_2021_LIMITS.new_dwelling[input.elementType];
  const relativeUncertaintyPct = hasBridging
    ? ((rTotalUpper - rTotalLower) / (2 * rTotalCombined)) * 100
    : 0;

  return {
    standard: 'EN ISO 6946:2017 (+ UK Approved Document L 2021 check)',
    elementType: input.elementType,
    heatFlowDirection: dir,
    method: hasBridging ? 'COMBINED_METHOD_BRIDGED' : 'HOMOGENEOUS_SERIES',
    surfaceResistancesM2Kw: {
      rsi: round(rsi, 4),
      rse: round(rse, 4),
    },
    thermalResistanceM2Kw: {
      rTotalUpper: round(rTotalUpper, 4),
      rTotalLower: round(rTotalLower, 4),
      rTotalCombined: round(rTotalCombined, 4),
      combinedMethodSpreadPct: round(relativeUncertaintyPct, 2),
    },
    uValueWPerM2K: {
      uncorrected: round(uUncorrected, 4),
      deltaUCorrection: round(deltaU, 4),
      finalRounded: round(uCorrected, 2),
      finalPrecise: round(uCorrected, 4),
    },
    hygrothermalSurfaceFactor: {
      fRsi: round(fRsi, 3),
      meetsUkDwellingMouldThreshold075: fRsi >= 0.75,
    },
    ukPartL2021NewDwellingCheck: {
      limitingU: partLRef.limitingU,
      notionalU: partLRef.notionalU,
      passesLimitingStandard: uCorrected <= partLRef.limitingU,
      meetsNotionalTarget: partLRef.notionalU > 0 ? uCorrected <= partLRef.notionalU : uCorrected <= partLRef.limitingU,
    },
    layers: layerBreakdown,
  };
}

// ============================================================================
// 3. UK STATUTORY BIODIVERSITY NET GAIN (BNG) METRIC 4.0 ENGINE
// ============================================================================

export type BngDistinctiveness = 'very_high' | 'high' | 'medium' | 'low' | 'very_low';
export type BngCondition = 'good' | 'fairly_good' | 'moderate' | 'fairly_poor' | 'poor' | 'condition_na';
export type BngStrategicSignificance = 'high' | 'medium' | 'low';
export type BngDifficulty = 'low' | 'medium' | 'high' | 'very_high';
export type BngSpatialRisk = 'within_lpa_or_nca' | 'neighbouring_lpa_or_nca' | 'outside_lpa_and_nca';

export const BNG_STATUTORY_FACTORS = {
  distinctivenessScores: {
    very_high: 8,
    high: 6,
    medium: 4,
    low: 2,
    very_low: 0,
  } as Record<BngDistinctiveness, number>,
  conditionScores: {
    good: 3,
    fairly_good: 2.5,
    moderate: 2,
    fairly_poor: 1.5,
    poor: 1,
    condition_na: 1,
  } as Record<BngCondition, number>,
  strategicSignificanceMultipliers: {
    high: 1.15,
    medium: 1.1,
    low: 1.0,
  } as Record<BngStrategicSignificance, number>,
  difficultyMultipliers: {
    low: 1.0,
    medium: 0.67,
    high: 0.33,
    very_high: 0.1,
  } as Record<BngDifficulty, number>,
  spatialRiskMultipliers: {
    within_lpa_or_nca: 1.0,
    neighbouring_lpa_or_nca: 0.75,
    outside_lpa_and_nca: 0.5,
  } as Record<BngSpatialRisk, number>,
  statutoryAnnualDiscountRate: 0.035,
  statutoryMinimumNetGainPct: 10,
};

export function getBngTimeToTargetFactor(yearsToTarget: number): number {
  if (yearsToTarget <= 0) return 1.0;
  if (yearsToTarget > 30) return 0.32;
  return round(Math.pow(1 - BNG_STATUTORY_FACTORS.statutoryAnnualDiscountRate, yearsToTarget), 3);
}

export interface BngBaselineParcel {
  habitatName: string;
  size: number; // hectares for area, km for linear
  distinctiveness: BngDistinctiveness;
  condition: BngCondition;
  strategicSignificance: BngStrategicSignificance;
  retainedSize?: number;
  enhancedSize?: number;
}

export interface BngInterventionParcel {
  habitatName: string;
  interventionType: 'creation' | 'enhancement';
  locationScope: 'on_site' | 'off_site';
  size: number; // hectares for area, km for linear
  baselineDistinctiveness?: BngDistinctiveness;
  baselineCondition?: BngCondition;
  baselineStrategicSignificance?: BngStrategicSignificance;
  targetDistinctiveness: BngDistinctiveness;
  targetCondition: BngCondition;
  targetStrategicSignificance: BngStrategicSignificance;
  yearsToTargetCondition: number;
  difficulty: BngDifficulty;
  spatialRisk?: BngSpatialRisk;
}

export interface BngMetricInput {
  module?: 'area_habitats' | 'hedgerows' | 'watercourses';
  targetNetGainPct?: number; // default 10% statutory
  baselineParcels: BngBaselineParcel[];
  postInterventionParcels: BngInterventionParcel[];
}

function calcRawUnits(
  size: number,
  distinctiveness: BngDistinctiveness,
  condition: BngCondition,
  strategic: BngStrategicSignificance
): number {
  const d = BNG_STATUTORY_FACTORS.distinctivenessScores[distinctiveness];
  const c = BNG_STATUTORY_FACTORS.conditionScores[condition];
  const ss = BNG_STATUTORY_FACTORS.strategicSignificanceMultipliers[strategic];
  return size * d * c * ss;
}

export function calculateUkBngMetric(input: BngMetricInput) {
  const moduleName = input.module ?? 'area_habitats';
  const targetPct = input.targetNetGainPct ?? BNG_STATUTORY_FACTORS.statutoryMinimumNetGainPct;
  const unitLabel = moduleName === 'area_habitats' ? 'ha' : 'km';

  let baselineTotalUnits = 0;
  let retainedUnits = 0;
  let lostSize = 0;
  let lostUnits = 0;

  const baselineByDistinctiveness: Record<BngDistinctiveness, number> = {
    very_high: 0,
    high: 0,
    medium: 0,
    low: 0,
    very_low: 0,
  };
  const lostByDistinctiveness: Record<BngDistinctiveness, number> = {
    very_high: 0,
    high: 0,
    medium: 0,
    low: 0,
    very_low: 0,
  };

  const baselineBreakdown = input.baselineParcels.map((p) => {
    const raw = calcRawUnits(p.size, p.distinctiveness, p.condition, p.strategicSignificance);
    const retained = Math.min(p.size, p.retainedSize ?? 0);
    const enhanced = Math.min(p.size - retained, p.enhancedSize ?? 0);
    const lost = Math.max(0, p.size - retained - enhanced);

    const retainedParcelUnits = calcRawUnits(
      retained,
      p.distinctiveness,
      p.condition,
      p.strategicSignificance
    );
    const lostParcelUnits = calcRawUnits(lost, p.distinctiveness, p.condition, p.strategicSignificance);

    baselineTotalUnits += raw;
    retainedUnits += retainedParcelUnits;
    lostSize += lost;
    lostUnits += lostParcelUnits;
    baselineByDistinctiveness[p.distinctiveness] += raw;
    lostByDistinctiveness[p.distinctiveness] += lostParcelUnits;

    return {
      habitatName: p.habitatName,
      size: round(p.size, 4),
      unit: unitLabel,
      distinctiveness: p.distinctiveness,
      condition: p.condition,
      strategicSignificance: p.strategicSignificance,
      baselineUnits: round(raw, 4),
      retainedUnits: round(retainedParcelUnits, 4),
      lostUnits: round(lostParcelUnits, 4),
    };
  });

  let createdUnits = 0;
  let enhancedTotalUnits = 0;
  let offSiteUnits = 0;
  let onSiteCreatedOrEnhancedUnits = 0;

  const gainedByDistinctiveness: Record<BngDistinctiveness, number> = {
    very_high: 0,
    high: 0,
    medium: 0,
    low: 0,
    very_low: 0,
  };

  const interventionBreakdown = input.postInterventionParcels.map((p) => {
    const timeFactor = getBngTimeToTargetFactor(p.yearsToTargetCondition);
    const diffFactor = BNG_STATUTORY_FACTORS.difficultyMultipliers[p.difficulty];
    const spatialFactor =
      p.locationScope === 'off_site'
        ? BNG_STATUTORY_FACTORS.spatialRiskMultipliers[p.spatialRisk ?? 'within_lpa_or_nca']
        : 1.0;

    let finalUnits = 0;
    let upliftUnits = 0;

    if (p.interventionType === 'creation') {
      const potential = calcRawUnits(
        p.size,
        p.targetDistinctiveness,
        p.targetCondition,
        p.targetStrategicSignificance
      );
      finalUnits = potential * timeFactor * diffFactor * spatialFactor;
      upliftUnits = finalUnits;
      createdUnits += finalUnits;
    } else {
      const baseD = p.baselineDistinctiveness ?? p.targetDistinctiveness;
      const baseC = p.baselineCondition ?? 'poor';
      const baseSS = p.baselineStrategicSignificance ?? p.targetStrategicSignificance;
      const baseVal = calcRawUnits(p.size, baseD, baseC, baseSS);
      const targetVal = calcRawUnits(
        p.size,
        p.targetDistinctiveness,
        p.targetCondition,
        p.targetStrategicSignificance
      );
      const rawUplift = Math.max(0, targetVal - baseVal);
      upliftUnits = rawUplift * timeFactor * diffFactor;
      // In statutory metric, spatial risk applies to off-site total/uplift delivery
      finalUnits = (baseVal + upliftUnits) * spatialFactor;
      enhancedTotalUnits += finalUnits;
    }

    if (p.locationScope === 'off_site') {
      offSiteUnits += finalUnits;
    } else {
      onSiteCreatedOrEnhancedUnits += finalUnits;
    }

    gainedByDistinctiveness[p.targetDistinctiveness] += finalUnits;

    return {
      habitatName: p.habitatName,
      interventionType: p.interventionType,
      locationScope: p.locationScope,
      size: round(p.size, 4),
      unit: unitLabel,
      multipliers: {
        timeToTargetFactor: timeFactor,
        difficultyFactor: diffFactor,
        spatialRiskFactor: spatialFactor,
      },
      upliftUnits: round(upliftUnits, 4),
      postInterventionUnits: round(finalUnits, 4),
    };
  });

  const postInterventionTotalUnits = retainedUnits + onSiteCreatedOrEnhancedUnits + offSiteUnits;
  const netUnitChange = postInterventionTotalUnits - baselineTotalUnits;
  const netGainPct =
    baselineTotalUnits > 0 ? (netUnitChange / baselineTotalUnits) * 100 : postInterventionTotalUnits > 0 ? 100 : 0;

  const requiredPostUnits = baselineTotalUnits * (1 + targetPct / 100);
  const shortfallUnits = Math.max(0, requiredPostUnits - postInterventionTotalUnits);
  const meetsStatutoryTarget = netGainPct >= targetPct - 1e-6;

  // Trading rules check (Environment Act / Statutory Metric Rules)
  const tradingWarnings: string[] = [];
  if (lostByDistinctiveness.very_high > 0) {
    tradingWarnings.push(
      `Loss of Very High distinctiveness habitat (${round(lostByDistinctiveness.very_high, 2)} units) requires bespoke LPA/Natural England compensation.`
    );
  }
  if (lostByDistinctiveness.high > gainedByDistinctiveness.high + gainedByDistinctiveness.very_high) {
    tradingWarnings.push(
      `High distinctiveness trading deficit: lost ${round(lostByDistinctiveness.high, 2)} units, gained only ${round(gainedByDistinctiveness.high + gainedByDistinctiveness.very_high, 2)} High/Very High units (same habitat type required).`
    );
  }
  if (
    lostByDistinctiveness.medium >
    gainedByDistinctiveness.medium + gainedByDistinctiveness.high + gainedByDistinctiveness.very_high
  ) {
    tradingWarnings.push(
      `Medium distinctiveness trading deficit: lost ${round(lostByDistinctiveness.medium, 2)} units without sufficient Medium or higher replacement.`
    );
  }

  return {
    standard: 'UK Statutory Biodiversity Metric (BNG Metric 4.0 / Environment Act 2021 Schedule 7A)',
    module: moduleName,
    targetNetGainPct: targetPct,
    summary: {
      baselineUnits: round(baselineTotalUnits, 4),
      retainedUnits: round(retainedUnits, 4),
      lostUnits: round(lostUnits, 4),
      lostSize: round(lostSize, 4),
      onSiteCreatedOrEnhancedUnits: round(onSiteCreatedOrEnhancedUnits, 4),
      offSiteUnits: round(offSiteUnits, 4),
      postInterventionTotalUnits: round(postInterventionTotalUnits, 4),
      netUnitChange: round(netUnitChange, 4),
      netGainPct: round(netGainPct, 2),
      requiredPostUnitsForTarget: round(requiredPostUnits, 4),
      shortfallUnitsToTarget: round(shortfallUnits, 4),
      status: meetsStatutoryTarget ? 'PASS_STATUTORY_BNG' : 'DEFICIT_ACTION_REQUIRED',
    },
    tradingRules: {
      compliantWithDistinctivenessRules: tradingWarnings.length === 0,
      warnings: tradingWarnings,
    },
    breakdown: {
      createdUnitsTotal: round(createdUnits, 4),
      enhancedUnitsTotal: round(enhancedTotalUnits, 4),
      baselineParcels: baselineBreakdown,
      postInterventionParcels: interventionBreakdown,
    },
  };
}

// ============================================================================
// 4. MCS MIS 3005-D / BS EN 12831 HEAT PUMP SIZING ENGINE
// ============================================================================

export type RoomType = 'living_room' | 'bedroom' | 'bathroom' | 'kitchen' | 'hallway' | 'other';

export interface HeatLossRoomInput {
  roomName: string;
  roomType?: RoomType;
  internalTempC?: number;
  floorAreaM2: number;
  ceilingHeightM: number;
  airChangesPerHour?: number;
  elements: Array<{
    elementName: string;
    areaM2: number;
    uValueWPerM2K: number;
    adjacentTempC?: number; // defaults to externalDesignTempC
  }>;
}

export interface McsHeatPumpInput {
  externalDesignTempC?: number; // UK average -3.0 C
  designFlowTempC?: 35 | 45 | 50 | 55;
  returnDeltaTc?: number; // default 5 K
  thermalBridgingYValue?: number; // default 0.08 W/m2K on exposed envelope
  occupantsCount?: number; // for MCS DHW allowance
  dhwAllowanceKw?: number; // explicit override
  rooms: HeatLossRoomInput[];
}

const DEFAULT_ROOM_TEMPS: Record<RoomType, number> = {
  living_room: 21,
  bedroom: 18,
  bathroom: 22,
  kitchen: 18,
  hallway: 18,
  other: 20,
};

const DEFAULT_ROOM_ACH: Record<RoomType, number> = {
  living_room: 1.0,
  bedroom: 1.0,
  bathroom: 1.5,
  kitchen: 1.5,
  hallway: 1.5,
  other: 1.0,
};

const STANDARD_HP_SIZES_KW = [4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 28, 32];

export function calculateMcsHeatPumpSizing(input: McsHeatPumpInput) {
  const tExt = input.externalDesignTempC ?? -3.0;
  const flowTemp = input.designFlowTempC ?? 45;
  const deltaTWater = input.returnDeltaTc ?? 5;
  const mwt = flowTemp - deltaTWater / 2;
  const yVal = input.thermalBridgingYValue ?? 0.08;

  let totalFloorArea = 0;
  let totalVolume = 0;
  let totalFabricWatts = 0;
  let totalThermalBridgeWatts = 0;
  let totalVentWatts = 0;

  const roomResults = input.rooms.map((room) => {
    const rType = room.roomType ?? 'other';
    const ti = room.internalTempC ?? DEFAULT_ROOM_TEMPS[rType];
    const ach = room.airChangesPerHour ?? DEFAULT_ROOM_ACH[rType];
    const vol = room.floorAreaM2 * room.ceilingHeightM;

    let fabricW = 0;
    let exposedAreaM2 = 0;

    for (const el of room.elements) {
      const tAdj = el.adjacentTempC ?? tExt;
      const dT = Math.max(0, ti - tAdj);
      fabricW += el.uValueWPerM2K * el.areaM2 * dT;
      if (el.adjacentTempC === undefined || el.adjacentTempC <= tExt + 2) {
        exposedAreaM2 += el.areaM2;
      }
    }

    const tbW = yVal * exposedAreaM2 * Math.max(0, ti - tExt);
    const ventW = 0.33 * ach * vol * Math.max(0, ti - tExt);
    const roomTotalW = fabricW + tbW + ventW;

    // Radiator oversizing multiplier relative to EN 442 ΔT50 (MWT 70C / Ti 20C)
    const emitterDeltaT = Math.max(5, mwt - ti);
    const emitterCorrectionFactor = Math.pow(50 / emitterDeltaT, 1.3);

    totalFloorArea += room.floorAreaM2;
    totalVolume += vol;
    totalFabricWatts += fabricW;
    totalThermalBridgeWatts += tbW;
    totalVentWatts += ventW;

    return {
      roomName: room.roomName,
      roomType: rType,
      designInternalTempC: ti,
      volumeM3: round(vol, 2),
      fabricHeatLossW: round(fabricW, 1),
      thermalBridgingW: round(tbW, 1),
      ventilationHeatLossW: round(ventW, 1),
      totalRoomHeatLossW: round(roomTotalW, 1),
      specificHeatLossWPerM2: round(roomTotalW / room.floorAreaM2, 1),
      en442RadiatorMultiplierFromDt50: round(emitterCorrectionFactor, 2),
      equivalentDt50RadiatorRatingRequiredW: round(roomTotalW * emitterCorrectionFactor, 0),
    };
  });

  const totalSpaceWatts = totalFabricWatts + totalThermalBridgeWatts + totalVentWatts;
  const totalSpaceKw = totalSpaceWatts / 1000;
  const dhwKw =
    input.dhwAllowanceKw ?? (input.occupantsCount ? input.occupantsCount * 0.25 : 0);
  const totalDesignLoadKw = totalSpaceKw + dhwKw;

  // MCS MIS 3005-D recommends matching heat pump output at design outdoor temp (typically 100-110% of space load)
  const recommendedNominalSizeKw =
    STANDARD_HP_SIZES_KW.find((s) => s >= totalDesignLoadKw) ?? Math.ceil(totalDesignLoadKw);

  const scopByFlowTemp: Record<number, number> = {
    35: 4.35,
    45: 3.7,
    50: 3.3,
    55: 2.95,
  };
  const estimatedScop = scopByFlowTemp[flowTemp] ?? 3.5;

  return {
    standard: 'MCS MIS 3005-D / BS EN 12831 Heat Pump & Emitter Sizing',
    designConditions: {
      externalDesignTempC: tExt,
      designFlowTempC: flowTemp,
      meanWaterTempC: round(mwt, 1),
      thermalBridgingYValueWPerM2K: yVal,
      totalHeatedFloorAreaM2: round(totalFloorArea, 2),
      totalHeatedVolumeM3: round(totalVolume, 2),
    },
    heatLossSummary: {
      fabricHeatLossW: round(totalFabricWatts, 1),
      thermalBridgingHeatLossW: round(totalThermalBridgeWatts, 1),
      ventilationHeatLossW: round(totalVentWatts, 1),
      totalSpaceHeatLossW: round(totalSpaceWatts, 1),
      totalSpaceHeatLossKw: round(totalSpaceKw, 2),
      dhwAllowanceKw: round(dhwKw, 2),
      totalDesignHeatLoadKw: round(totalDesignLoadKw, 2),
      wholeBuildingSpecificHeatLossWPerM2: round(totalSpaceWatts / totalFloorArea, 1),
    },
    heatPumpSelection: {
      recommendedCapacityAtDesignTempKw: recommendedNominalSizeKw,
      estimatedScop,
      partL2021Max55CFlowCompliant: flowTemp <= 55,
      sizingNote:
        recommendedNominalSizeKw > totalDesignLoadKw * 1.25
          ? 'Verify modulation turn-down ratio to avoid short-cycling in mild weather.'
          : 'Well-matched to MCS 3005-D steady-state design load.',
    },
    rooms: roomResults,
  };
}

// ============================================================================
// 5. UK APPROVED DOCUMENT L (2021) COMPLIANCE CHECKER
// ============================================================================

export type PartLBuildingContext = keyof typeof PART_L_2021_LIMITS;

export interface PartLComplianceInput {
  context: PartLBuildingContext;
  externalWallU?: number;
  roofU?: number;
  floorU?: number;
  partyWallU?: number;
  windowU?: number;
  opaqueDoorU?: number;
  airPermeabilityM3Hm2Pa50?: number;
  thermalBridgingYValue?: number;
  heatingFlowTempC?: number;
}

export function checkUkPartLCompliance(input: PartLComplianceInput) {
  const limits = PART_L_2021_LIMITS[input.context];
  const checks: Array<{
    parameter: string;
    proposedValue: number;
    limitingMax: number;
    notionalTarget: number;
    unit: string;
    passesLimiting: boolean;
    meetsNotional: boolean;
    marginToLimit: number;
  }> = [];

  const addCheck = (
    parameter: string,
    val: number | undefined,
    limitingMax: number,
    notionalTarget: number,
    unit: string
  ) => {
    if (val === undefined) return;
    checks.push({
      parameter,
      proposedValue: round(val, 3),
      limitingMax,
      notionalTarget,
      unit,
      passesLimiting: val <= limitingMax,
      meetsNotional: notionalTarget > 0 ? val <= notionalTarget : val <= limitingMax,
      marginToLimit: round(limitingMax - val, 3),
    });
  };

  addCheck('External Wall U-value', input.externalWallU, limits.external_wall.limitingU, limits.external_wall.notionalU, 'W/m2K');
  addCheck('Roof U-value', input.roofU, limits.roof.limitingU, limits.roof.notionalU, 'W/m2K');
  addCheck('Floor U-value', input.floorU, limits.floor.limitingU, limits.floor.notionalU, 'W/m2K');
  addCheck('Party Wall U-value', input.partyWallU, limits.party_wall.limitingU, limits.party_wall.notionalU, 'W/m2K');
  addCheck('Window / Glazed Door U-value', input.windowU, limits.window.limitingU, limits.window.notionalU, 'W/m2K');
  addCheck('Opaque Door U-value', input.opaqueDoorU, limits.opaque_door.limitingU, limits.opaque_door.notionalU, 'W/m2K');
  addCheck(
    'Air Permeability (@50 Pa)',
    input.airPermeabilityM3Hm2Pa50,
    limits.air_permeability_m3_h_m2.limiting,
    limits.air_permeability_m3_h_m2.notional,
    'm3/(h.m2)'
  );
  addCheck(
    'Thermal Bridging y-value',
    input.thermalBridgingYValue,
    limits.thermal_bridging_y.defaultUnaccredited,
    limits.thermal_bridging_y.notional,
    'W/m2K'
  );
  addCheck(
    'Wet Heating Design Flow Temp',
    input.heatingFlowTempC,
    limits.max_flow_temp_c,
    45,
    'degC'
  );

  const failedChecks = checks.filter((c) => !c.passesLimiting);
  const notMeetingNotional = checks.filter((c) => !c.meetsNotional);

  return {
    standard: 'UK Building Regulations Approved Document L (2021 Edition, England)',
    context: input.context,
    overallStatus: failedChecks.length === 0 ? 'COMPLIANT_LIMITING_STANDARDS' : 'NON_COMPLIANT_FAILS_LIMITING',
    checksEvaluated: checks.length,
    failedLimitingCount: failedChecks.length,
    belowNotionalTargetCount: notMeetingNotional.length,
    checks,
    remediationItems: failedChecks.map(
      (f) => `Reduce ${f.parameter} from ${f.proposedValue} to <= ${f.limitingMax} ${f.unit} (notional: ${f.notionalTarget} ${f.unit}).`
    ),
  };
}

// ============================================================================
// 6. HYGROTHERMAL DEW POINT & MOULD RISK ENGINE (EN ISO 13788 / BS 5250)
// ============================================================================

export interface CondensationInput {
  indoorTempC: number;
  indoorRelativeHumidityPct: number;
  outdoorTempC: number;
  uValueWPerM2K?: number;
  fRsi?: number;
  rsiM2Kw?: number; // default 0.25 for internal corner / 0.13 for wall plane per ISO 13788
}

function saturationVapourPressurePa(tempC: number): number {
  if (tempC >= 0) {
    return 610.5 * Math.exp((17.269 * tempC) / (237.3 + tempC));
  }
  return 610.5 * Math.exp((21.875 * tempC) / (265.5 + tempC));
}

function dewPointFromVapourPressure(pvPa: number): number {
  const ratio = Math.max(1e-6, pvPa / 610.5);
  const lnRatio = Math.log(ratio);
  if (pvPa >= 610.5) {
    return (237.3 * lnRatio) / (17.269 - lnRatio);
  }
  return (265.5 * lnRatio) / (21.875 - lnRatio);
}

export function calculateCondensationDewPoint(input: CondensationInput) {
  const rsi = input.rsiM2Kw ?? 0.25; // EN ISO 13788 uses Rsi = 0.25 m2K/W for corners/mould risk
  const deltaT = input.indoorTempC - input.outdoorTempC;

  let effectiveFRsi: number;
  if (input.fRsi !== undefined) {
    effectiveFRsi = input.fRsi;
  } else if (input.uValueWPerM2K !== undefined) {
    effectiveFRsi = Math.max(0, 1 - rsi * input.uValueWPerM2K);
  } else {
    throw new Error('Either fRsi or uValueWPerM2K must be provided');
  }

  const pSatIndoor = saturationVapourPressurePa(input.indoorTempC);
  const pvIndoor = (input.indoorRelativeHumidityPct / 100) * pSatIndoor;
  const dewPointC = dewPointFromVapourPressure(pvIndoor);

  const tSurface = input.outdoorTempC + effectiveFRsi * deltaT;
  const pSatSurface = saturationVapourPressurePa(tSurface);
  const surfaceRhPct = Math.min(100, (pvIndoor / pSatSurface) * 100);

  // Critical minimum surface vapour pressure for 80% RH (mould) and 100% RH (condensation)
  const pSatCritMould = pvIndoor / 0.8;
  const tCritMould = dewPointFromVapourPressure(pSatCritMould);
  const fRsiCritMould = deltaT > 0 ? Math.max(0, (tCritMould - input.outdoorTempC) / deltaT) : 0;
  const fRsiCritCondensation = deltaT > 0 ? Math.max(0, (dewPointC - input.outdoorTempC) / deltaT) : 0;

  let riskLevel: 'LOW_SAFE' | 'MOULD_RISK_RH_OVER_80' | 'SURFACE_CONDENSATION_RISK';
  if (tSurface <= dewPointC || surfaceRhPct >= 99.9) {
    riskLevel = 'SURFACE_CONDENSATION_RISK';
  } else if (surfaceRhPct >= 80) {
    riskLevel = 'MOULD_RISK_RH_OVER_80';
  } else {
    riskLevel = 'LOW_SAFE';
  }

  return {
    standard: 'EN ISO 13788 / BS 5250 Hygrothermal Surface Temperature & Mould Risk',
    inputs: {
      indoorTempC: input.indoorTempC,
      indoorRelativeHumidityPct: input.indoorRelativeHumidityPct,
      outdoorTempC: input.outdoorTempC,
      rsiUsedM2Kw: rsi,
      fRsi: round(effectiveFRsi, 3),
    },
    psychrometrics: {
      indoorSaturationVapourPressurePa: round(pSatIndoor, 1),
      indoorActualVapourPressurePa: round(pvIndoor, 1),
      dewPointTempC: round(dewPointC, 2),
      internalSurfaceTempC: round(tSurface, 2),
      internalSurfaceRelativeHumidityPct: round(surfaceRhPct, 1),
    },
    criticalThresholds: {
      mouldLimitTempC_80PctRh: round(tCritMould, 2),
      criticalFRsiForMouldPrevention: round(fRsiCritMould, 3),
      criticalFRsiForCondensationPrevention: round(fRsiCritCondensation, 3),
    },
    assessment: {
      riskLevel,
      passesMouldCriteriaRhUnder80: surfaceRhPct < 80,
      passesCondensationCriteria: tSurface > dewPointC,
    },
  };
}
