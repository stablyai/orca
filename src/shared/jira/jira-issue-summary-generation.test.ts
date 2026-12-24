import { expect, it } from 'vitest'
import { sanitizeGeneratedJiraIssueSummary } from './jira-issue-summary-generation'

it('drops a quote pair that wraps the whole generated summary', () => {
  expect(sanitizeGeneratedJiraIssueSummary('«Corriger la connexion SSO»')).toBe(
    'Corriger la connexion SSO'
  )
  expect(sanitizeGeneratedJiraIssueSummary('»Login reparieren«')).toBe('Login reparieren')
  expect(sanitizeGeneratedJiraIssueSummary('“Fix SSO login”')).toBe('Fix SSO login')
  expect(sanitizeGeneratedJiraIssueSummary('「ログインを修正」')).toBe('ログインを修正')
  expect(sanitizeGeneratedJiraIssueSummary('"`Fix SSO login`"')).toBe('Fix SSO login')
  expect(sanitizeGeneratedJiraIssueSummary("# 'Fix SSO login'")).toBe('Fix SSO login')
  expect(sanitizeGeneratedJiraIssueSummary('”Fixa inloggning”')).toBe('Fixa inloggning')
  expect(sanitizeGeneratedJiraIssueSummary('„Login reparieren“')).toBe('Login reparieren')
  expect(sanitizeGeneratedJiraIssueSummary("'Fix the user's login'")).toBe("Fix the user's login")
})

it('keeps a quote that only ends the summary', () => {
  expect(sanitizeGeneratedJiraIssueSummary('Не работает кнопка «Сохранить»')).toBe(
    'Не работает кнопка «Сохранить»'
  )
  expect(sanitizeGeneratedJiraIssueSummary('Rename the "Save" button')).toBe(
    'Rename the "Save" button'
  )
})

it('keeps quotes that open and close separate quoted terms', () => {
  expect(sanitizeGeneratedJiraIssueSummary('«Сохранить» не работает в «Настройках»')).toBe(
    '«Сохранить» не работает в «Настройках»'
  )
  expect(sanitizeGeneratedJiraIssueSummary('"Save" fails after "Export"')).toBe(
    '"Save" fails after "Export"'
  )
})
