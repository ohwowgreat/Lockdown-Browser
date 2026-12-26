// How a submission is scored. The dashboard, the CSV and the server all use
// this, so they can never disagree about a student's total.

export const MAX_POINTS = 1000
const round = n => Math.round(n * 100) / 100

// Reads points typed by a teacher: 0 to `max`, at most two decimals, with a
// decimal point or comma. Returns null for anything else.
export function parsePoints(value, max = MAX_POINTS) {
  const text = String(value ?? '').trim().replace(',', '.')
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return null
  const n = Number(text)
  return n <= max && round(n) === n ? n : null
}

// What a question is worth. Exams made before points existed count 1 each.
export const questionPoints = q => parsePoints(q.points) ?? 1

const isBlank = ans => ans === undefined || ans === null || (typeof ans === 'string' && !ans.trim())

// The points one answer got, or null while it still needs a teacher. Multiple
// choice scores itself and an empty answer is worth nothing, unless the
// teacher gave points for it. `grade` is what the teacher saved: the points
// and what the question was worth then. If its worth has changed since, 4 of 5
// must not quietly become 4 of 10, so the answer has to be graded again. Only
// 0 stays 0.
export function gradeAnswer(q, ans, grade) {
  const max = questionPoints(q)
  if (q.type === 'multiple_choice') return { max, points: Number.isInteger(ans) && ans === q.correct ? max : 0 }
  if (grade && (grade.max === max || grade.points === 0)) return { max, points: grade.points }
  const outdated = grade || null
  if (max === 0 || (isBlank(ans) && !outdated)) return { max, points: 0, blank: isBlank(ans) }
  return { max, points: null, outdated }
}

// A submission's total. While `ungraded` is above 0 the points are what has
// been given so far, not a result.
export function scoreSubmission(questions, sub) {
  let points = 0, max = 0, ungraded = 0
  for (const q of questions) {
    const g = gradeAnswer(q, sub.answers?.[q.id], sub.grades?.[q.id])
    max += g.max
    if (g.points === null) ungraded += 1
    else points += g.points
  }
  return { points: round(points), max: round(max), ungraded }
}
