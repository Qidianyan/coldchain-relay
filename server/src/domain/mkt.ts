/**
 * USP <1079> / ICH Q1A Mean Kinetic Temperature (MKT) & Thermal Stability Budget Engine.
 *
 * Uses the Haynes (1971) Arrhenius formula:
 *   T_K = (DeltaH / R) / -ln( (1/N) * sum( exp( -DeltaH / (R * T_i) ) ) )
 *
 * Standard pharmaceutical activation energy:
 *   DeltaH = 83.14472 kJ/mol, R = 8.314472e-3 kJ/(mol*K) => DeltaH / R = 10000.0 K
 */

export const ARRHENIUS_DELTA_H_OVER_R = 10000.0; // Kelvin (exact USP <1079> default)
const KELVIN_OFFSET = 273.15;

export interface ThermalSample {
  tempC: number;
  durationMin: number;
}

export interface StabilityAssessment {
  mktCelsius: number;
  baselineTempC: number;
  currentTempC: number;
  maxAllowedTempC: number;
  maxMktCeilingC: number;
  accelerationFactor: number;
  remainingStabilityMin: number;
  severity: 'NOMINAL' | 'WARNING' | 'CRITICAL' | 'BREACHED';
  recommendedAction: 'MONITOR' | 'DISPATCH_BACKUP_REEFER' | 'AUTHORIZE_DRY_ICE_TRANSFER' | 'ISSUE_GDP_QUARANTINE';
}

/**
 * Computes weighted Mean Kinetic Temperature (in °C) over variable-duration intervals.
 */
export function computeMeanKineticTemperature(samples: ThermalSample[]): number {
  if (samples.length === 0) {
    throw new Error('At least one thermal sample is required for MKT calculation');
  }

  let totalMinutes = 0;
  let weightedExpSum = 0;

  for (const s of samples) {
    const mins = Math.max(0.1, s.durationMin);
    const tempK = s.tempC + KELVIN_OFFSET;
    weightedExpSum += mins * Math.exp(-ARRHENIUS_DELTA_H_OVER_R / tempK);
    totalMinutes += mins;
  }

  const meanExp = weightedExpSum / totalMinutes;
  const mktKelvin = ARRHENIUS_DELTA_H_OVER_R / -Math.log(meanExp);
  return Number((mktKelvin - KELVIN_OFFSET).toFixed(2));
}

/**
 * Evaluates current cold-chain excursion severity and remaining thermal stability window.
 */
export function assessThermalExcursion(params: {
  baselineTempC: number;
  baselineHours: number;
  currentTempC: number;
  excursionDurationMin: number;
  maxAllowedTempC: number;
  maxMktCeilingC: number;
  totalExcursionBudgetDegMin: number;
  consumedBudgetDegMin: number;
}): StabilityAssessment {
  const {
    baselineTempC,
    baselineHours,
    currentTempC,
    excursionDurationMin,
    maxAllowedTempC,
    maxMktCeilingC,
    totalExcursionBudgetDegMin,
    consumedBudgetDegMin
  } = params;

  const mktCelsius = computeMeanKineticTemperature([
    { tempC: baselineTempC, durationMin: Math.max(1, baselineHours * 60) },
    { tempC: currentTempC, durationMin: Math.max(1, excursionDurationMin) }
  ]);

  // Arrhenius degradation acceleration rate relative to labeled max storage temp
  const refK = maxAllowedTempC + KELVIN_OFFSET;
  const curK = currentTempC + KELVIN_OFFSET;
  const rawRate = Math.exp(ARRHENIUS_DELTA_H_OVER_R * (1 / refK - 1 / curK));
  const accelerationFactor = Number(Math.max(0.25, rawRate).toFixed(2));

  // Compute remaining stability minutes using Arrhenius-weighted excess thermal load
  const excessDeg = Math.max(0, currentTempC - maxAllowedTempC);
  const currentLoadDegMin = excessDeg * excursionDurationMin * Math.max(1, accelerationFactor);
  const remainingBudget = Math.max(0, totalExcursionBudgetDegMin - consumedBudgetDegMin - currentLoadDegMin);

  let remainingStabilityMin: number;
  if (excessDeg <= 0) {
    remainingStabilityMin = 240;
  } else {
    const burnRatePerMin = excessDeg * Math.max(1, accelerationFactor);
    remainingStabilityMin = Math.max(0, Math.round(remainingBudget / Math.max(0.2, burnRatePerMin)));
  }

  let severity: StabilityAssessment['severity'];
  let recommendedAction: StabilityAssessment['recommendedAction'];

  if (currentTempC >= maxAllowedTempC + 6.0 || mktCelsius > maxMktCeilingC || remainingStabilityMin <= 4) {
    severity = 'BREACHED';
    recommendedAction = 'ISSUE_GDP_QUARANTINE';
  } else if (currentTempC >= maxAllowedTempC + 1.2 || remainingStabilityMin <= 25) {
    severity = 'CRITICAL';
    recommendedAction = 'DISPATCH_BACKUP_REEFER';
  } else if (currentTempC > maxAllowedTempC) {
    severity = 'WARNING';
    recommendedAction = 'AUTHORIZE_DRY_ICE_TRANSFER';
  } else {
    severity = 'NOMINAL';
    recommendedAction = 'MONITOR';
  }

  return {
    mktCelsius,
    baselineTempC,
    currentTempC,
    maxAllowedTempC,
    maxMktCeilingC,
    accelerationFactor,
    remainingStabilityMin,
    severity,
    recommendedAction
  };
}
