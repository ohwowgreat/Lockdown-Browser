import React from 'react'
import { Icon } from './Icon'
import PasteText from './PasteText'
import GradeInput from './GradeInput'
import { gradeAnswer } from '../../shared/grading'
import styles from './SubmissionDetail.module.css'

const EVENT_ICON = {
  violation: Icon.warning, note: Icon.clipboard, submitted: Icon.check, joined: Icon.arrowIn, disconnected: Icon.arrowOut,
  keystrokes: Icon.keyboard, brief_exit: Icon.back, env: Icon.monitor, duplicate_submission: Icon.warning, released: Icon.key,
  new_device: Icon.monitor, handed_in: Icon.check,
}

// One student's full submission: every answer with its points, then that
// student's activity log for the sitting. `onNext` opens the next submission
// that needs grading, if there is one.
export default function SubmissionDetail({ sub, exam, events, onGrade, onNext }) {
  const studentEvents = (events || []).filter(e => e.student_name === sub.student_name)
  return (
    <div className={styles.wrap}>
      <h3 className={styles.section}>Answers</h3>
      <div className={styles.answers}>
        {exam.questions.map((q, qi) => {
          const ans = sub.answers?.[q.id]
          const result = gradeAnswer(q, ans, sub.grades?.[q.id])
          const isCorrect = q.type === 'multiple_choice' ? ans === q.correct : null
          return (
            <div
              key={q.id}
              className={`${styles.answerRow} ${isCorrect === true ? styles.answerCorrect : isCorrect === false ? styles.answerWrong : ''}`}
            >
              <div className={styles.answerMeta}>
                <span className={styles.answerQNum}>Q{qi + 1}</span>
                <span className={styles.answerType}>{q.type.replace('_', ' ')}</span>
                {isCorrect === true && <span className={styles.answerMark}>✓ Correct</span>}
                {isCorrect === false && <span className={styles.answerMarkWrong}>✗ Wrong</span>}
                {isCorrect !== null && <span className={styles.answerPoints}>{result.points} of {result.max}</span>}
              </div>
              <p className={styles.answerQ}>{q.text}</p>
              {q.type === 'drawing' ? (
                ans
                  ? <img src={ans} alt="Student drawing" className={styles.drawing} />
                  : <p className={styles.noAnswer}>(no drawing)</p>
              ) : q.type === 'multiple_choice' ? (
                <div className={styles.mcOptions}>
                  {q.options.map((opt, i) => (
                    <div key={i} className={`${styles.mcOpt} ${i === q.correct ? styles.mcCorrect : ''} ${ans === i && i !== q.correct ? styles.mcChosen : ''}`}>
                      {i === q.correct && '✓ '}
                      {ans === i && i !== q.correct && '✗ '}
                      {opt}
                      {i === q.correct && ans !== i && <span className={styles.mcHint}> (correct answer)</span>}
                    </div>
                  ))}
                </div>
              ) : (
                <p className={styles.answerA}>{ans || <em className={styles.noAnswer}>(no answer)</em>}</p>
              )}
              {q.type !== 'multiple_choice' && result.max > 0 && (
                <GradeInput key={sub.from_draft ? 'draft' : 'own'} label={`question ${qi + 1}`} result={result} onSave={points => onGrade(sub, q.id, points)} />
              )}
            </div>
          )
        })}
      </div>

      {onNext && (
        <button className="btn-primary" style={{ marginTop: '1rem' }} onClick={onNext}>Next student to grade</button>
      )}

      {studentEvents.length > 0 && (
        <>
          <h3 className={styles.section} style={{ marginTop: '1.25rem' }}>Activity Log</h3>
          <div className={styles.eventList}>
            {studentEvents.map((e, i) => {
              const EventIcon = EVENT_ICON[e.type]
              return (
              <div key={e.id ?? i} className={`${styles.eventRow} ${styles[`event_${e.type}`] || ''}`}>
                <span className={styles.eventTime}>{new Date(e.at).toLocaleTimeString()}</span>
                <div className={styles.eventMsg}>
                  {EventIcon && <><EventIcon size={14} /> </>}{e.type === 'submitted' && e.detail ? `submitted late: ${e.detail}` : e.detail || e.type}
                  <PasteText text={e.paste_text} />
                </div>
              </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
