const MAX_NAME_LENGTH = 80

// The one spelling of a student's name used everywhere: join, live feed and
// submission. Stray spaces must not turn one student into two.
export function normalizeStudentName(name) {
  if (typeof name !== 'string') return ''
  return name.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH).trim()
}
