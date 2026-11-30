export function classifyCandidate(candidate, rules) {
  const { rawValue } = candidate;

  if (rawValue == null) {
    return {
      statusCode: 'INVALID',
      ruleId: null,
      validationNote: candidate.validationNote ?? 'rawValue tidak ada',
    };
  }

  const matched = (rules || []).find((rule) => rawValue >= rule.minValue && rawValue <= rule.maxValue);

  if (!matched) {
    return {
      statusCode: 'UNKNOWN',
      ruleId: null,
      validationNote: `Nilai ${rawValue} di luar semua rentang aturan`,
    };
  }

  return { statusCode: matched.statusCode, ruleId: matched.id, validationNote: null };
}
