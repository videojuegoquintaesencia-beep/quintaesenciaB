import { describe, expect, it } from 'vitest'
import {
  buildProposal,
  centsToEurosInput,
  formatValidUntil,
  isProposalExpired,
  markProposalSent,
  parseEurosToCents,
  proposalInputSchema,
  proposalLineDetail,
  proposalSchema,
  validUntilFrom,
  type ProposalInput,
} from '@/lib/proposal'

const input = (over: Partial<ProposalInput> = {}): ProposalInput => ({
  lines: [
    { productId: 'camiseta', description: 'Camisetas del club', sizes: { M: 30, L: 20, XL: 0 }, unitCents: 1250 },
    { productId: 'otro', description: 'Diseño del logotipo', sizes: { unica: 1 }, unitCents: 3000 },
  ],
  shippingCents: 495,
  validityDays: 15,
  message: '',
  ...over,
})

describe('totales de la propuesta', () => {
  it('los calcula a partir de unidades y precio, y descarta las tallas a 0', () => {
    const p = buildProposal(input(), { vatRate: 0.21 })
    expect(p.lines.map((l) => [l.quantity, l.totalCents])).toEqual([[50, 62_500], [1, 3000]])
    expect(p.lines[0]!.sizes).toEqual({ M: 30, L: 20 })
    expect(p.subtotalCents).toBe(65_500)
    expect(p.totalCents).toBe(65_995)
    expect(p.vatCents).toBe(Math.round(65_995 - 65_995 / 1.21))
    expect(proposalSchema.safeParse(p).success).toBe(true)
  })

  it('ignora cualquier total que venga en la entrada', () => {
    const parsed = proposalInputSchema.parse({ ...input(), totalCents: 1, lines: input().lines.map((l) => ({ ...l, totalCents: 1, quantity: 1 })) })
    expect(buildProposal(parsed, { vatRate: 0.21 }).totalCents).toBe(65_995)
  })

  it('un borrador nuevo no está enviado; al retocarlo conserva envío y validez', () => {
    const draft = buildProposal(input(), { vatRate: 0.21 })
    expect([draft.sentAt, draft.validUntil, draft.acceptedAt]).toEqual([null, null, null])
    const sent = markProposalSent(draft, new Date('2026-06-01T10:00:00Z'))
    const edited = buildProposal(input({ shippingCents: 0 }), { vatRate: 0.21, previous: sent })
    expect([edited.sentAt, edited.validUntil]).toEqual([sent.sentAt, sent.validUntil])
  })
})

describe('validación de la entrada', () => {
  const invalid = (over: unknown) => proposalInputSchema.safeParse({ ...input(), ...(over as object) }).success
  it.each([
    ['sin líneas', { lines: [] }],
    ['sin unidades', { lines: [{ ...input().lines[0], sizes: { M: 0 } }] }],
    ['talla que el producto no tiene', { lines: [{ ...input().lines[0], sizes: { XXXL: 1 } }] }],
    ['precio negativo', { lines: [{ ...input().lines[0], unitCents: -1 }] }],
    ['precio con decimales de céntimo', { lines: [{ ...input().lines[0], unitCents: 12.5 }] }],
    ['descripción vacía', { lines: [{ ...input().lines[0], description: '   ' }] }],
    ['producto desconocido', { lines: [{ ...input().lines[0], productId: 'bolso' }] }],
    ['envío negativo', { shippingCents: -1 }],
    ['validez de 0 días', { validityDays: 0 }],
  ])('rechaza %s', (_, over) => {
    expect(invalid(over)).toBe(false)
  })
})

describe('validez', () => {
  // El último día cuenta entero en hora peninsular, también al cruzar los cambios de hora (29 mar y 25 oct de 2026).
  it.each([
    ['invierno', '2026-01-10T12:00:00Z', 15, '2026-01-25T22:59:59.000Z', '25 de enero de 2026'],
    ['verano', '2026-07-01T12:00:00Z', 15, '2026-07-16T21:59:59.000Z', '16 de julio de 2026'],
    ['de invierno a verano', '2026-03-20T12:00:00Z', 15, '2026-04-04T21:59:59.000Z', '4 de abril de 2026'],
    ['de verano a invierno', '2026-10-20T12:00:00Z', 15, '2026-11-04T22:59:59.000Z', '4 de noviembre de 2026'],
    ['el propio día del cambio', '2026-10-24T12:00:00Z', 1, '2026-10-25T22:59:59.000Z', '25 de octubre de 2026'],
  ])('%s', (_, sent, days, until, label) => {
    expect(validUntilFrom(new Date(sent), days)).toBe(until)
    expect(formatValidUntil(until)).toBe(label)
  })

  it('caduca justo después del último segundo; un borrador no caduca', () => {
    const validUntil = '2026-01-25T22:59:59.000Z'
    expect(isProposalExpired({ validUntil }, Date.parse(validUntil))).toBe(false)
    expect(isProposalExpired({ validUntil }, Date.parse(validUntil) + 1)).toBe(true)
    expect(isProposalExpired({ validUntil: null })).toBe(false)
  })
})

describe('importes escritos a mano', () => {
  it.each([['12,50', 1250], ['12.5', 1250], ['12', 1200], [' 7,05 € ', 705], ['0', 0], ['0,1', 10]])('%j → %i céntimos', (text, cents) => {
    expect(parseEurosToCents(text)).toBe(cents)
  })

  // "1.250" es ambiguo (¿mil doscientos cincuenta o 1,25?): mejor pedir que se corrija que cobrar otra cosa.
  it.each(['', 'abc', '-5', '1,255', '1.250', '1.250,00', '12,', '1e3'])('rechaza %j', (text) => {
    expect(parseEurosToCents(text)).toBeNull()
  })

  it('ida y vuelta sin perder céntimos', () => {
    for (const cents of [0, 1, 9, 10, 99, 100, 1999, 123_456]) expect(parseEurosToCents(centsToEurosInput(cents))).toBe(cents)
  })

  it('el detalle de línea usa singular y plural', () => {
    expect(proposalLineDetail({ productId: 'otro', sizes: { unica: 1 }, quantity: 1, unitCents: 3000 })).toMatch(/^1 unidad · 30,00\s€ por unidad$/)
    expect(proposalLineDetail({ productId: 'camiseta', sizes: { M: 2, L: 1 }, quantity: 3, unitCents: 1250 })).toMatch(/^Camiseta · 3 unidades \(2 × M, 1 × L\) · 12,50\s€ por unidad$/)
  })
})
