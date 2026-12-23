/**
 * Del presupuesto aceptado a la factura, contra la base de datos real en memoria: aceptación (idempotencia, zonas de
 * envío del panel, versión de la propuesta), cierre como ganado, numeración e inmutabilidad de las facturas y
 * protección de precios en el checkout. Cada prueba arranca con una base vacía (ver db.test.ts).
 */
import type { Client } from '@libsql/client'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { NewOrderInput } from '@/lib/orders'
import type { ProposalInput } from '@/lib/proposal'
import { encodePng } from '../helpers/png'

type Globals = typeof globalThis & { __puDb?: Client; __puDbReady?: Promise<void>; __puSettingsCache?: unknown; __puInvoiceChain?: unknown }
const g = globalThis as Globals

function resetGlobals() {
  g.__puDb?.close()
  delete g.__puDb
  delete g.__puDbReady
  delete g.__puSettingsCache
  delete g.__puInvoiceChain
}

async function fresh() {
  resetGlobals()
  vi.resetModules()
  vi.stubEnv('DATABASE_URL', 'file::memory:')
  vi.stubEnv('DATABASE_AUTH_TOKEN', '')
  const [db, orders, settings, quotes, accept, invoices, doc, proposal, checkout, files, schema] = await Promise.all([
    import('@/lib/db'),
    import('@/lib/orders'),
    import('@/lib/settings'),
    import('@/lib/quotes'),
    import('@/lib/quote-accept'),
    import('@/lib/invoices'),
    import('@/lib/invoice-document'),
    import('@/lib/proposal'),
    import('@/lib/checkout'),
    import('@/lib/files'),
    import('@/lib/settings-schema'),
  ])
  await db.getDb()
  return { orders, settings, quotes, accept, invoices, doc, proposal, checkout, files, schema }
}
type Fresh = Awaited<ReturnType<typeof fresh>>

afterEach(() => {
  vi.unstubAllEnvs()
})
afterAll(resetGlobals)

const consents = { terms: true, privacy: true, noWithdrawal: true, artworkRights: true }
const customer = { name: 'Laura Gil', email: 'laura@example.com', phone: '600112233', company: 'Club Ejemplo', taxId: 'G12345678', wantsInvoice: true }
const address = (postalCode = '28001', city = 'Madrid', province = 'Madrid') => ({ name: 'Laura Gil', line1: 'Calle Mayor 1', line2: '', postalCode, city, province, country: 'ES' })
const body = (over: object = {}) => ({ customer, shipping: address(), consents, ...over })

const proposalInput: ProposalInput = {
  lines: [
    { productId: 'camiseta', description: '50 camisetas con el escudo', sizes: { M: 30, L: 20 }, unitCents: 1250 },
    { productId: 'otro', description: 'Preparación del logotipo', sizes: { unica: 1 }, unitCents: 3000 },
  ],
  shippingCents: 495,
  validityDays: 15,
  message: '',
}

async function sentQuote(app: Fresh, input = proposalInput) {
  const quote = await app.quotes.createQuote({ name: 'Laura Gil', company: 'Club Ejemplo', email: 'laura@example.com', phone: '', products: ['camiseta'], quantity: 50, deadline: '', message: 'Camisetas para el club', fileIds: [], consent: true })
  const proposal = app.proposal.markProposalSent(app.proposal.buildProposal(input, { vatRate: 0.21 }))
  return (await app.quotes.markQuoteProposalSent(quote.id, proposal))!
}

async function accept(app: Fresh, quoteId: string, raw: unknown = body()) {
  return app.accept.acceptProposal((await app.quotes.getQuote(quoteId))!, raw, 'demo', await app.settings.getCatalog(), {})
}

function orderInput(over: Partial<NewOrderInput> = {}): NewOrderInput {
  return {
    customer: { name: 'Ana López', email: 'ana@example.com', phone: '600112233' },
    shipping: { ...address(), name: 'Ana López', country: 'ES' },
    items: [
      {
        lineId: 'linea1234567', productId: 'camiseta', productName: 'Camiseta', colorId: 'blanco', colorName: 'Blanco', colorHex: '#FFFFFF', sizes: { M: 1 }, quantity: 1,
        unitBaseCents: 890, printCents: 250, prints: [{ areaId: 'frente', label: 'Frente', usedCm2: 100, cents: 250 }], sizeSurchargeCents: 0, grossCents: 1140, discountPct: 0,
        discountCents: 0, totalCents: 1140, design: { v: 1, productId: 'camiseta', colorId: 'blanco', areas: {} }, previews: {}, printFiles: {},
      },
    ],
    subtotalCents: 1140, shippingCents: 495, totalCents: 1635, vatCents: 284, paymentProvider: 'demo', ...over,
  } as NewOrderInput
}

/** Todos los pedidos, también los pendientes de pago (la lista del panel los omite por defecto). */
async function allOrders(app: Fresh) {
  return (await app.orders.listOrders({ includeUnpaid: true, limit: 50 })).rows
}

async function paidOrder(app: Fresh, over: Partial<NewOrderInput> = {}) {
  const order = await app.orders.createOrder(orderInput(over))
  await app.orders.markOrderPaid(order.id, { provider: 'demo' })
  return order.id
}

describe('aceptar una propuesta', () => {
  it('crea el pedido con los importes guardados y, al pagarse, el presupuesto queda ganado', async () => {
    const app = await fresh()
    const quote = await sentQuote(app)
    // Lo que mande el navegador sobre importes no cuenta.
    const res = await accept(app, quote.id, body({ totalCents: 1, lines: [] }))
    if (!res.ok) throw new Error(res.error)
    const order = (await app.orders.getOrderById(res.orderId))!
    expect([order.subtotalCents, order.shippingCents, order.totalCents]).toEqual([65_500, 495, 65_995])
    expect(order.status).toBe('pending_payment')
    expect([order.quoteId, order.quoteNumber]).toEqual([quote.id, quote.number])
    expect(order.items.map((i) => [i.kind, i.description, i.quantity])).toEqual([
      ['quote', '50 camisetas con el escudo', 50],
      ['quote', 'Preparación del logotipo', 1],
    ])
    expect((await app.quotes.getQuote(quote.id))!.status).toBe('quoted')
    await app.orders.markOrderPaid(order.id, { provider: 'demo' })
    expect((await app.quotes.getQuote(quote.id))!.status).toBe('won')
  })

  it('dos aceptaciones a la vez dejan un solo pedido vivo y las dos devuelven ese', async () => {
    const app = await fresh()
    const quote = await sentQuote(app)
    const results = await Promise.all([1, 2, 3].map(() => app.accept.acceptProposal(quote, body(), 'demo', app.schema.DEFAULT_CATALOG, {})))
    const ids = results.map((r) => (r.ok ? r.orderId : r.error))
    expect(new Set(ids).size).toBe(1)
    const rows = await allOrders(app)
    expect(rows).toHaveLength(3) // las tres llegaron a crear pedido: la carrera ha ocurrido de verdad
    expect(rows.filter((o) => o.status !== 'cancelled').map((o) => o.id)).toEqual([ids[0]])
  })

  it('usa las zonas de envío que la dueña edita en el panel, no las de código', async () => {
    const app = await fresh()
    const canarias = body({ shipping: address('35001', 'Las Palmas de Gran Canaria', 'Las Palmas') })
    const quote = await sentQuote(app)
    const before = await accept(app, quote.id, canarias)
    expect(before).toMatchObject({ ok: false, status: 422 })

    const { shipping } = await app.settings.getSettings()
    await app.settings.saveSettingsSection('shipping', { ...shipping, excludedPostalPrefixes: ['51', '52'], excludedZonesLabel: 'Ceuta y Melilla' })
    expect(await accept(app, quote.id, canarias)).toMatchObject({ ok: true })
  })

  it('no acepta a ciegas una propuesta retocada mientras el cliente la miraba', async () => {
    const app = await fresh()
    const quote = await sentQuote(app)
    const seen = quote.proposal!.updatedAt
    const edited = app.proposal.buildProposal({ ...proposalInput, shippingCents: 9900 }, { vatRate: 0.21, previous: quote.proposal, now: new Date(Date.parse(seen) + 1000) })
    await app.quotes.saveQuoteProposal(quote.id, edited)
    expect(await accept(app, quote.id, body({ proposalVersion: seen }))).toMatchObject({ ok: false, status: 409, code: 'proposal_changed' })
    expect(await allOrders(app)).toEqual([])
    expect(await accept(app, quote.id, body({ proposalVersion: edited.updatedAt }))).toMatchObject({ ok: true })
  })

  it('caducada no se acepta; con el pedido cancelado se puede volver a aceptar', async () => {
    const app = await fresh()
    const quote = await sentQuote(app)
    const expired = { ...quote, proposal: { ...quote.proposal!, validUntil: '2020-01-01T00:00:00.000Z' } }
    expect(await app.accept.acceptProposal(expired, body(), 'demo', app.schema.DEFAULT_CATALOG, {})).toMatchObject({ status: 409, code: 'expired' })

    const first = await accept(app, quote.id)
    if (!first.ok) throw new Error(first.error)
    await app.orders.updateOrderStatus(first.orderId, 'cancelled', { actor: 'admin' })
    const second = await accept(app, quote.id)
    if (!second.ok) throw new Error(second.error)
    expect(second.orderId).not.toBe(first.orderId)
    expect((await app.quotes.getQuote(quote.id))!.orderId).toBe(second.orderId)
  })

  it('faltan consentimientos: no se crea nada', async () => {
    const app = await fresh()
    const quote = await sentQuote(app)
    expect(await accept(app, quote.id, body({ consents: { ...consents, terms: false } }))).toMatchObject({ ok: false, status: 422 })
    expect(await allOrders(app)).toEqual([])
  })
})

describe('facturas', () => {
  it('base + cuota = importe en cualquier importe', async () => {
    const { doc } = await fresh()
    for (let cents = 0; cents <= 20_000; cents++) {
      const { netCents, vatCents } = doc.splitVat(cents, 0.21)
      if (netCents + vatCents !== cents || netCents < 0 || vatCents < 0) throw new Error(`Descuadre en ${cents}: ${netCents} + ${vatCents}`)
    }
  })

  it('numera sin huecos ni repetidos con emisiones simultáneas, y repetir no consume número', async () => {
    const app = await fresh()
    const ids: string[] = []
    for (let i = 0; i < 6; i++) ids.push(await paidOrder(app))
    const results = await Promise.all([...ids, ids[0]!, ids[0]!].map((id) => app.invoices.issueInvoice(id)))
    const year = app.doc.invoiceYear(new Date())
    const numbers = new Set(results.map((r) => (r.ok ? r.record.invoice.number : r.error)))
    expect([...numbers].sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `F-${year}-000${n}`))
    expect(results.filter((r) => r.ok && r.created)).toHaveLength(6)
  })

  it('una vez emitida no cambia aunque se editen los datos del titular; la siguiente ya usa los nuevos', async () => {
    const app = await fresh()
    const { business } = await app.settings.getSettings()
    await app.settings.saveSettingsSection('business', { ...business, legalName: 'Taller de Pruebas Uno', taxId: '00000000T' })
    const [a, b] = [await paidOrder(app), await paidOrder(app)]
    await app.invoices.issueInvoice(a)
    await app.settings.saveSettingsSection('business', { ...business, legalName: 'Taller de Pruebas Dos', taxId: '00000000T' })
    await app.invoices.issueInvoice(b)
    expect((await app.invoices.getInvoiceRecord(a))!.invoice.issuer.name).toBe('Taller de Pruebas Uno')
    expect((await app.invoices.getInvoiceRecord(b))!.invoice.issuer.name).toBe('Taller de Pruebas Dos')
  })

  it('la de un presupuesto lleva la descripción acordada, la empresa y su NIF, y cuadra con el pedido', async () => {
    const app = await fresh()
    const quote = await sentQuote(app)
    const res = await accept(app, quote.id)
    if (!res.ok) throw new Error(res.error)
    await app.orders.markOrderPaid(res.orderId, { provider: 'demo' })
    await app.invoices.issueInvoice(res.orderId)
    const { invoice } = (await app.invoices.getInvoiceRecord(res.orderId))!
    expect(invoice.lines.map((l) => l.description)).toEqual(['50 camisetas con el escudo', 'Preparación del logotipo', 'Gastos de envío'])
    expect(invoice.lines[0]!.detail).toBe(`Camiseta · 30 × M, 20 × L · Según presupuesto ${quote.number}`)
    expect(invoice.recipient).toMatchObject({ name: 'Club Ejemplo', attention: 'Laura Gil', taxId: 'G12345678' })
    expect(invoice.totals.grossCents).toBe(65_995)
    expect(invoice.totals.netCents + invoice.totals.vatCents).toBe(65_995)
  })

  it('solo se factura lo cobrado, y la rectificativa es la original en negativo', async () => {
    const app = await fresh()
    const pending = await app.orders.createOrder(orderInput())
    expect(await app.invoices.issueInvoice(pending.id)).toMatchObject({ ok: false, status: 409 })
    expect(await app.invoices.issueInvoice('noexiste12345678')).toMatchObject({ ok: false, status: 404 })

    const id = await paidOrder(app)
    expect(await app.invoices.issueRectification(id)).toMatchObject({ ok: false, status: 409 })
    await app.invoices.issueInvoice(id)
    expect(await app.invoices.issueRectification(id)).toMatchObject({ ok: false, status: 409 }) // sigue cobrado
    await app.orders.updateOrderStatus(id, 'refunded', { actor: 'admin' })
    const res = await app.invoices.issueRectification(id)
    if (!res.ok || !res.record.rectification) throw new Error('sin rectificativa')
    const { invoice, rectification } = res.record
    expect(rectification.number).toMatch(/^R-\d{4}-0001$/)
    expect(rectification.rectifies?.number).toBe(invoice.number)
    for (const key of ['netCents', 'vatCents', 'grossCents'] as const) expect(rectification.totals[key]).toBe(-invoice.totals[key])
    expect(await app.invoices.issueRectification(id)).toMatchObject({ ok: true, created: false })
  })
})

describe('checkout con precios editados en el panel', () => {
  async function cartBody(app: Fresh, expectedTotalCents?: number) {
    const [preview, print] = await Promise.all([
      app.files.saveFile({ kind: 'preview', name: 'vista.png', mime: 'image/png', bytes: encodePng({ width: 300, height: 350 }) }),
      app.files.saveFile({ kind: 'print', name: 'impresion.png', mime: 'image/png', bytes: encodePng({ width: 1182, height: 296 }) }),
    ])
    return {
      lines: [
        {
          id: 'linea1234567', productId: 'camiseta', colorId: 'blanco', sizes: { M: 1 }, previews: { front: preview.id }, printFiles: { frente: print.id },
          design: { v: 1, productId: 'camiseta', colorId: 'blanco', areas: { frente: { layers: [{ id: 'texto-1', type: 'text', x: 15, y: 20, width: 20, height: 5, rotation: 0, text: 'HOLA', font: 'fredoka', sizeCm: 4, fill: '#1b1340', align: 'center', bold: true }] } } },
        },
      ],
      customer: { name: 'Ana López', email: 'ana@example.com', phone: '600112233', company: '', taxId: '' },
      shipping: address(),
      consents,
      expectedTotalCents,
    }
  }

  it('cobra el precio vigente solo si es el que el cliente está viendo', async () => {
    const app = await fresh()
    const seen = 1140 + 495
    expect(await app.checkout.prepareOrder(await cartBody(app, seen), 'demo')).toMatchObject({ ok: true, input: { totalCents: seen } })

    const { pricing } = await app.settings.getSettings()
    const camiseta = pricing.products.camiseta!
    await app.settings.saveSettingsSection('pricing', { ...pricing, products: { ...pricing.products, camiseta: { ...camiseta, basePriceCents: camiseta.basePriceCents + 300 } } })
    const changed = await app.checkout.prepareOrder(await cartBody(app, seen), 'demo')
    expect(changed).toMatchObject({ ok: false, status: 409, code: 'price_changed' })
    expect(changed.ok ? '' : changed.error).toMatch(/19,35\s€/)
    // Decir un total más bajo nunca abarata el pedido; con el correcto, se cobra el nuevo.
    expect(await app.checkout.prepareOrder(await cartBody(app, 1), 'demo')).toMatchObject({ ok: false, code: 'price_changed' })
    expect(await app.checkout.prepareOrder(await cartBody(app, seen + 300), 'demo')).toMatchObject({ ok: true, input: { totalCents: seen + 300 } })
  })
})
