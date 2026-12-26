// What the changelog page shows, newest first. Add an entry when a change is
// something teachers or students will notice, in their words. The page is
// public, students included: leave out how detection works, its thresholds,
// and the details of security fixes.
export const changelog = [
  {
    date: '2026-12-26',
    title: 'Grading for every question',
    changes: [
      'Teachers can set how many points each question is worth.',
      'Written answers and drawings are graded in the Submissions tab. Multiple choice scores itself.',
      'Total points show in the Submissions tab and the CSV once everything is graded.',
      'The table of submissions fits on a phone.',
    ],
  },
  {
    date: '2026-12-25',
    title: 'Safer exams, saved answers and backups',
    changes: [
      'Answers are saved to the server every couple of seconds while a student works.',
      'If a device breaks, the teacher can let the student continue on another one with the saved answers and the remaining time, or hand in what was saved.',
      'The Live tab shows who is disconnected and when their answers were last saved.',
      'Reloading the page no longer resets a student’s violations, pause or clock.',
      'Work that arrives late is still saved, and marked late for the teacher.',
      'Two students can no longer join a sitting under the same name.',
      'Drawings are kept after a reload.',
      'Students see a notice when keystroke logging is on.',
      'The exam builder says when a save fails, and keeps the correct answer when another option is deleted.',
      'Deleting an exam also deletes its students’ names, answers and activity.',
      'Teacher accounts are created by invitation, and a forgotten password can be reset with a one-time link from the administrator.',
      'Exams and students’ answers are backed up every night.',
    ],
  },
  {
    date: '2026-12-06',
    title: 'Pasted text in the activity log',
    changes: [
      'When a student pastes into an answer, the teacher can read the pasted text in the activity log.',
    ],
  },
  {
    date: '2026-09-27',
    title: 'New teacher dashboard',
    changes: [
      'Exams are listed on the left with search and filters. Everything about the selected exam is on the right, in tabs.',
      'Students can join by link or by scanning a QR code.',
      'Exams can be duplicated, archived or given a new join code.',
      'Each time an exam is reopened it starts a new sitting, so results from different classes stay separate.',
      'Questions can have a PDF attached.',
      'The activity log gives the reason for each violation, and notes brief exits and extra displays.',
      'The exam timer keeps counting when a student reloads the page.',
      'Exporting results as CSV works again.',
    ],
  },
  {
    date: '2026-06-29',
    title: 'Calculators and exam preview',
    changes: [
      'Teachers can add a scientific or graphing Desmos calculator to any question.',
      'Preview shows an exam the way students will see it.',
    ],
  },
  {
    date: '2026-06-15',
    title: 'Breaks and unreliable Wi-Fi',
    changes: [
      'Teachers can pause a student for a break and resume them.',
      'Answers survive a lost connection, a refresh or a crash, and are submitted once the connection is back.',
      'Leaving the exam window by accident for a moment no longer counts as a violation.',
      'Grammarly and spellcheck are turned off in answer fields.',
    ],
  },
  {
    date: '2026-06-01',
    title: 'Teacher accounts, images and drawings',
    changes: [
      'Teachers have their own accounts and see only their own exams.',
      'Questions can include an image, and students can answer with a drawing.',
      'Each exam has its own settings for leaving the window, copy and paste, and keystroke logging.',
    ],
  },
  {
    date: '2026-05-30',
    title: 'First version of ExamLock',
    changes: [
      'Teachers build exams and watch them live. Students join with a code and work in fullscreen.',
      'Submissions show each answer, the score and the student’s activity, and can be exported as CSV.',
    ],
  },
]
