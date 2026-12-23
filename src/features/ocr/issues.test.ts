import { issueCounts } from './issues'

describe('issueCounts', () => {
  it('counts errors and warnings, not info lines', () => {
    expect(
      issueCounts([
        { code: 'TOTAL_MISMATCH', severity: 'error' },
        { code: 'LOW_CONFIDENCE', severity: 'warning' },
        { code: 'LOW_CONFIDENCE', severity: 'warning' },
        { code: 'CONTACT_NEW', severity: 'info' },
      ]),
    ).toEqual({ errors: 1, warnings: 2 })
    expect(issueCounts(null)).toEqual({ errors: 0, warnings: 0 })
  })
})
