// Removes one option from a multiple choice question, keeping `correct` on the
// same answer. If the correct answer itself is removed nothing is marked
// (null), so the teacher has to choose again rather than get a silent guess.
export function withoutOption(q, idx) {
  const options = q.options.filter((_, i) => i !== idx)
  let correct = q.correct
  if (correct === idx) correct = null
  else if (correct > idx) correct -= 1
  return { ...q, options, correct }
}

export function hasCorrectAnswer(q) {
  return Number.isInteger(q.correct) && q.correct >= 0 && q.correct < q.options.length
}
