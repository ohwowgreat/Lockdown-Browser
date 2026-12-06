import React from 'react'
import styles from './PasteText.module.css'

export default function PasteText({ text }) {
  if (!text) return null
  return (
    <details className={styles.pasteText}>
      <summary>View clipboard text</summary>
      <p dir="auto">{text}</p>
    </details>
  )
}
