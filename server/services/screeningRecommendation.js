const RECOMMENDATION_POLICY = 'strong-requirements-v1';
const { isCorruptText } = require('./cvTextQuality');

function getQuantitativeAnalysis(requirements, roleFit, experience) {
  const components = [
    { score: requirements, maximum: 60 },
    { score: roleFit, maximum: 20 },
    { score: experience, maximum: 20 },
  ];
  if (!components.every(({ score }) => Number.isFinite(score))) return null;
  const total = components.reduce((sum, { score, maximum }) => sum + Math.round((Math.max(0, Math.min(100, score)) / 100) * maximum), 0);
  return { total, recommendation: total >= 80 ? 'Strong Hire' : total >= 60 ? 'Consider' : 'Reject' };
}

function recommendationFromAssessment(assessment) {
  const requirements = assessment?.requirements;
  const fits = ['strong', 'partial', 'not_met'];
  if (!Array.isArray(requirements) || requirements.length === 0 || requirements.some(item =>
    !item || typeof item.requirement !== 'string' || !item.requirement.trim() || !fits.includes(item.fit)
  )) return 'Review needed';

  const strongCount = requirements.filter(item => item.fit === 'strong').length;
  if (strongCount >= 3) return 'Strong Hire';
  if (strongCount >= 1) return 'Consider';
  return 'Reject';
}

function recommendationForSavedScreening(rawJson, unreliableText = false) {
  try {
    const raw = JSON.parse(rawJson || '{}');
    const requirements = raw.assessment?.requirements;
    const reasons = Array.isArray(raw.assessment?.reasons) ? raw.assessment.reasons : [];
    if (!unreliableText && Array.isArray(requirements) && ![...requirements, ...reasons].some(item => isCorruptText(item?.evidence))) {
      return recommendationFromAssessment(raw.assessment);
    }
  } catch (_) {}
  return 'Review needed';
}

function recommendationForScreeningRow(row) {
  return recommendationForSavedScreening(row.raw_json, isCorruptText(row.resume_text) || isCorruptText(row.summary));
}

module.exports = { RECOMMENDATION_POLICY, getQuantitativeAnalysis, recommendationFromAssessment, recommendationForSavedScreening, recommendationForScreeningRow };