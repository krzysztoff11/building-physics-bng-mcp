import { describe, it, expect } from 'vitest';
import {
  calculateIso6946UValue,
  calculateUkBngMetric,
  calculateMcsHeatPumpSizing,
  checkUkPartLCompliance,
  calculateCondensationDewPoint,
  MATERIAL_THERMAL_SPECS,
  getBngTimeToTargetFactor,
} from '../src/building-engine';
import worker from '../src/index';

describe('Building Physics & UK BNG Engine — Standards Verification', () => {
  it('calculates EN ISO 6946 homogeneous cavity wall U-value and passes UK Part L limiting standard', () => {
    // Standard UK cavity wall: plasterboard 12.5mm + aerated block 100mm + PIR 100mm + 50mm cavity + brick 102.5mm
    const res = calculateIso6946UValue({
      elementType: 'external_wall',
      layers: [
        { name: 'Gypsum Plasterboard', materialCode: 'PLASTERBOARD_GYPSUM', thicknessMm: 12.5 },
        { name: 'Aerated Concrete Inner Leaf', materialCode: 'AERATED_CONCRETE_BLOCK', thicknessMm: 100 },
        { name: 'PIR Cavity Insulation', materialCode: 'PIR_FOAM_BOARD', thicknessMm: 100 },
        { name: 'Residual Cavity 50mm', materialCode: 'AIR_CAVITY_UNVENTILATED_50MM' },
        { name: 'Brick Outer Leaf', materialCode: 'BRICK_OUTER_LEAF', thicknessMm: 102.5 },
      ],
    });
    // Expected R_tot ~ 0.13 + 0.0595 + 0.9091 + 4.5455 + 0.18 + 0.1331 + 0.04 = 5.997 m2K/W -> U ~ 0.167 W/m2K
    expect(res.method).toBe('HOMOGENEOUS_SERIES');
    expect(res.thermalResistanceM2Kw.rTotalCombined).toBeCloseTo(6.0, 1);
    expect(res.uValueWPerM2K.finalPrecise).toBeCloseTo(0.1667, 2);
    expect(res.hygrothermalSurfaceFactor.meetsUkDwellingMouldThreshold075).toBe(true);
    expect(res.ukPartL2021NewDwellingCheck.passesLimitingStandard).toBe(true);
    expect(res.ukPartL2021NewDwellingCheck.meetsNotionalTarget).toBe(true);
  });

  it('applies EN ISO 6946 Combined Method accurately for timber-stud bridged wall', () => {
    const res = calculateIso6946UValue({
      elementType: 'external_wall',
      layers: [
        { name: 'Plasterboard', materialCode: 'PLASTERBOARD_GYPSUM', thicknessMm: 15 },
        { name: 'OSB', materialCode: 'OSB_SHEATHING', thicknessMm: 12 },
        {
          name: 'Mineral Wool between Timber Studs',
          materialCode: 'MINERAL_WOOL_BATT',
          thicknessMm: 140,
          bridge: {
            label: 'Softwood Studs 15%',
            fraction: 0.15,
            materialCode: 'SOFTWOOD_TIMBER',
          },
        },
        { name: 'External Brick', materialCode: 'BRICK_OUTER_LEAF', thicknessMm: 102 },
      ],
    });
    expect(res.method).toBe('COMBINED_METHOD_BRIDGED');
    expect(res.thermalResistanceM2Kw.rTotalUpper).toBeGreaterThan(
      res.thermalResistanceM2Kw.rTotalLower
    );
    expect(res.uValueWPerM2K.finalPrecise).toBeGreaterThan(0.25);
    expect(res.uValueWPerM2K.finalPrecise).toBeLessThan(0.35);
  });

  it('computes UK Statutory BNG Metric 4.0 units, time-to-target discount, 10% gain, and trading rules', () => {
    expect(getBngTimeToTargetFactor(0)).toBe(1);
    expect(getBngTimeToTargetFactor(10)).toBeCloseTo(0.7, 3);
    expect(getBngTimeToTargetFactor(32)).toBe(0.32);

    const res = calculateUkBngMetric({
      module: 'area_habitats',
      targetNetGainPct: 10,
      baselineParcels: [
        {
          habitatName: 'Modified grassland (poor)',
          size: 1.0, // 1 ha * 2 (low) * 1 (poor) * 1.0 = 2.00 units
          distinctiveness: 'low',
          condition: 'poor',
          strategicSignificance: 'low',
          retainedSize: 0.2, // 0.40 retained
        },
      ],
      postInterventionParcels: [
        {
          habitatName: 'Other neutral grassland (moderate)',
          interventionType: 'creation',
          locationScope: 'on_site',
          size: 0.5, // 0.5 * 4 (medium) * 2 (moderate) * 1.1 (medium SS) = 4.4 * time(5=0.837) * diff(1.0) = 3.6828
          targetDistinctiveness: 'medium',
          targetCondition: 'moderate',
          targetStrategicSignificance: 'medium',
          yearsToTargetCondition: 5,
          difficulty: 'low',
        },
      ],
    });
    expect(res.summary.baselineUnits).toBeCloseTo(2.0, 4);
    expect(res.summary.retainedUnits).toBeCloseTo(0.4, 4);
    expect(res.summary.postInterventionTotalUnits).toBeGreaterThan(4.0);
    expect(res.summary.netGainPct).toBeGreaterThan(100);
    expect(res.summary.status).toBe('PASS_STATUTORY_BNG');
    expect(res.tradingRules.compliantWithDistinctivenessRules).toBe(true);
  });

  it('flags BNG distinctiveness trading deficit when High distinctiveness habitat is lost without replacement', () => {
    const res = calculateUkBngMetric({
      baselineParcels: [
        {
          habitatName: 'Lowland mixed deciduous woodland',
          size: 0.5,
          distinctiveness: 'high',
          condition: 'moderate',
          strategicSignificance: 'high',
          retainedSize: 0,
        },
      ],
      postInterventionParcels: [
        {
          habitatName: 'Modified grassland',
          interventionType: 'creation',
          locationScope: 'on_site',
          size: 1.0,
          targetDistinctiveness: 'low',
          targetCondition: 'good',
          targetStrategicSignificance: 'low',
          yearsToTargetCondition: 3,
          difficulty: 'low',
        },
      ],
    });
    expect(res.summary.status).toBe('DEFICIT_ACTION_REQUIRED');
    expect(res.tradingRules.compliantWithDistinctivenessRules).toBe(false);
    expect(res.tradingRules.warnings.length).toBeGreaterThan(0);
  });

  it('calculates MCS MIS 3005-D heat loss, radiator ΔT50 oversizing factor, and heat pump sizing', () => {
    const res = calculateMcsHeatPumpSizing({
      externalDesignTempC: -3,
      designFlowTempC: 45,
      occupantsCount: 3,
      rooms: [
        {
          roomName: 'Living Room',
          roomType: 'living_room',
          floorAreaM2: 28,
          ceilingHeightM: 2.5,
          elements: [
            { elementName: 'External Wall', areaM2: 22, uValueWPerM2K: 0.22 },
            { elementName: 'Windows', areaM2: 5, uValueWPerM2K: 1.2 },
            { elementName: 'Ground Floor', areaM2: 28, uValueWPerM2K: 0.15, adjacentTempC: 10 },
          ],
        },
        {
          roomName: 'Bedroom 1',
          roomType: 'bedroom',
          floorAreaM2: 18,
          ceilingHeightM: 2.5,
          elements: [
            { elementName: 'External Wall', areaM2: 16, uValueWPerM2K: 0.22 },
            { elementName: 'Window', areaM2: 3, uValueWPerM2K: 1.2 },
            { elementName: 'Roof', areaM2: 18, uValueWPerM2K: 0.13 },
          ],
        },
      ],
    });
    expect(res.heatLossSummary.totalSpaceHeatLossW).toBeGreaterThan(1000);
    expect(res.heatLossSummary.dhwAllowanceKw).toBe(0.75);
    expect(res.heatPumpSelection.recommendedCapacityAtDesignTempKw).toBeGreaterThanOrEqual(4);
    expect(res.heatPumpSelection.partL2021Max55CFlowCompliant).toBe(true);
    expect(res.rooms[0].en442RadiatorMultiplierFromDt50).toBeGreaterThan(2.5);
  });

  it('audits UK Part L 2021 compliance and reports failed elements', () => {
    const failRes = checkUkPartLCompliance({
      context: 'new_dwelling',
      externalWallU: 0.30, // fails 0.26 limit
      roofU: 0.11,
      windowU: 1.2,
      airPermeabilityM3Hm2Pa50: 4.5,
      heatingFlowTempC: 60, // fails 55C max
    });
    expect(failRes.overallStatus).toBe('NON_COMPLIANT_FAILS_LIMITING');
    expect(failRes.failedLimitingCount).toBe(2);
    expect(failRes.remediationItems.length).toBe(2);

    const passRes = checkUkPartLCompliance({
      context: 'new_dwelling',
      externalWallU: 0.18,
      roofU: 0.11,
      floorU: 0.13,
      windowU: 1.2,
      airPermeabilityM3Hm2Pa50: 4.5,
      heatingFlowTempC: 45,
    });
    expect(passRes.overallStatus).toBe('COMPLIANT_LIMITING_STANDARDS');
    expect(passRes.failedLimitingCount).toBe(0);
  });

  it('calculates EN ISO 13788 dew point and identifies mould risk when RH_si >= 80%', () => {
    const safeWall = calculateCondensationDewPoint({
      indoorTempC: 20,
      indoorRelativeHumidityPct: 55,
      outdoorTempC: 0,
      uValueWPerM2K: 0.18,
    });
    expect(safeWall.psychrometrics.dewPointTempC).toBeCloseTo(10.7, 1);
    expect(safeWall.assessment.riskLevel).toBe('LOW_SAFE');
    expect(safeWall.assessment.passesMouldCriteriaRhUnder80).toBe(true);

    const coldBridgeWall = calculateCondensationDewPoint({
      indoorTempC: 20,
      indoorRelativeHumidityPct: 65,
      outdoorTempC: -2,
      uValueWPerM2K: 1.4, // poorly insulated single brick / uninsulated corner
    });
    expect(coldBridgeWall.assessment.passesMouldCriteriaRhUnder80).toBe(false);
    expect(coldBridgeWall.assessment.riskLevel).not.toBe('LOW_SAFE');
  });

  it('exposes material thermal specs catalog', () => {
    expect(Object.keys(MATERIAL_THERMAL_SPECS).length).toBeGreaterThanOrEqual(15);
    expect(MATERIAL_THERMAL_SPECS.PIR_FOAM_BOARD.lambdaWmk).toBe(0.022);
  });
});

describe('Cloudflare Worker MCP HTTP Transport', () => {
  const envNoBilling = {
    SETTLEGRID_ENFORCE_BILLING: 'false',
    SETTLEGRID_TOOL_SLUG: 'building-physics-bng-mcp',
  };
  const envWithBilling = {
    SETTLEGRID_ENFORCE_BILLING: 'true',
    SETTLEGRID_TOOL_SLUG: 'building-physics-bng-mcp',
  };

  it('serves health, landing HTML with inline SVG favicon, and .well-known/mcp-server card', async () => {
    const health = await worker.fetch(new Request('https://test.workers.dev/health'), envNoBilling);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { status: string; toolsCount: number; zeroPii: boolean };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.toolsCount).toBe(6);
    expect(healthJson.zeroPii).toBe(true);

    const html = await worker.fetch(new Request('https://test.workers.dev/'), envNoBilling);
    expect(html.status).toBe(200);
    const htmlText = await html.text();
    expect(htmlText).toContain('data:image/svg+xml');

    const card = await worker.fetch(
      new Request('https://test.workers.dev/.well-known/mcp-server'),
      envNoBilling
    );
    expect(card.status).toBe(200);
    const cardJson = (await card.json()) as { name: string; version: string };
    expect(cardJson.name).toBe('building-physics-bng-mcp');
    expect(cardJson.version).toBe('1.0.0');
  });

  it('handles initialize, tools/list, and tools/call (and returns HTTP 402 when billing enforced without key)', async () => {
    const listRes = await worker.fetch(
      new Request('https://test.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      envWithBilling
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: unknown[] } };
    expect(listJson.result.tools.length).toBe(6);

    const unauthCall = await worker.fetch(
      new Request('https://test.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_building_physics_constants', arguments: { topic: 'part_l_2021' } },
        }),
      }),
      envWithBilling
    );
    expect(unauthCall.status).toBe(402);

    const okCall = await worker.fetch(
      new Request('https://test.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'list_building_physics_constants', arguments: { topic: 'materials' } },
        }),
      }),
      envNoBilling
    );
    expect(okCall.status).toBe(200);
    const okJson = (await okCall.json()) as { result: { content: Array<{ text: string }> } };
    expect(okJson.result.content[0].text).toContain('PIR_FOAM_BOARD');
  });
});
