import type { Page } from '@playwright/test'
import { baseURL, expect, test } from './fixtures'
import { loginAsAdmin } from './helpers/admin'
import { axeAvailable, describeViolations, seriousViolations } from './helpers/axe'
import { uniqueEmail } from './helpers/cart'
import { PAY_BUTTON, acceptConsents, fillCustomer } from './helpers/checkout'
import { lastQuoteOf } from './helpers/db'

/** Solicitud de presupuesto por la API pública (el formulario ya lo cubre formularios.spec.ts). */
async function requestQuote(page: Page, email: string) {
  const res = await page.request.post('/api/quotes', {
    data: { name: 'Laura Gil', company: 'Club Ejemplo', email, phone: '', products: ['camiseta'], quantity: 50, deadline: '', message: 'Camisetas con el escudo del club', fileIds: [], consent: true, website: '' },
  })
  expect(res.ok(), await res.text()).toBe(true)
  return lastQuoteOf(email)
}

/** Compone la propuesta en el panel y la envía. Devuelve la ruta pública que recibe el cliente. */
async function sendProposal(page: Page, quoteId: string): Promise<string> {
  await loginAsAdmin(page)
  await page.goto(`/admin/presupuestos/${quoteId}`)
  await page.getByLabel('Descripción').first().fill('50 camisetas con el escudo del club')
  await page.getByRole('textbox', { name: 'Unidades', exact: true }).fill('50')
  await page.getByLabel('Precio por unidad (€)').first().fill('12,50')
  await page.getByLabel('Coste de envío (€)').fill('9,90')
  await expect(page.getByLabel('Totales de la propuesta')).toContainText(/634,90\s€/)
  await page.getByRole('button', { name: 'Enviar al cliente' }).click()
  await expect(page.getByRole('button', { name: 'Reenviar al cliente' })).toBeVisible()
  const href = await page.locator('a[href*="/presupuesto/"]').first().getAttribute('href')
  const url = new URL(href!, baseURL())
  return url.pathname + url.search
}

const noViolations = async (page: Page) => {
  if (!axeAvailable) return
  const found = await seriousViolations(page)
  expect(found, describeViolations(found)).toEqual([])
}

test('un presupuesto se propone, se acepta, se paga y se factura', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const email = uniqueEmail('club')
  const quote = await requestQuote(page, email)
  const path = await sendProposal(page, quote.id)
  await noViolations(page)

  // El cliente abre el enlace en su propio navegador, sin la sesión del panel.
  const context = await browser.newContext({ baseURL: baseURL(), locale: 'es-ES' })
  const client = await context.newPage()
  await client.goto(path)
  await expect(client.getByRole('heading', { level: 1, name: `Tu presupuesto ${quote.number}` })).toBeVisible()
  await expect(client.getByRole('complementary', { name: 'La propuesta' })).toContainText(/634,90\s€/)
  await expect(client.locator('meta[name="robots"]').first()).toHaveAttribute('content', /noindex/)
  await noViolations(client)

  await fillCustomer(client, email)
  await client.getByLabel('Código postal').fill('28001')
  await expect(client.getByLabel('Provincia')).toHaveValue('Madrid')
  await client.getByLabel(/NIF/).fill('G12345678') // viene marcado como empresa porque la solicitud la traía
  await acceptConsents(client)
  await client.getByRole('button', { name: PAY_BUTTON }).click()
  await client.waitForURL(/\/pedido\/[a-z0-9]+\?t=/)
  await expect(client.getByRole('region', { name: 'Tu pedido' })).toContainText('50 camisetas con el escudo del club')
  await expect(client.getByRole('region', { name: 'Tu pedido' })).toContainText(`Según presupuesto ${quote.number}`)
  const orderUrl = new URL(client.url())
  const orderId = orderUrl.pathname.split('/').pop()!

  // El enlace del presupuesto ya no ofrece pagar otra vez.
  await client.goto(path)
  await expect(client.getByRole('heading', { name: 'Ya aceptaste esta propuesta' })).toBeVisible()
  await expect(client.getByRole('button', { name: PAY_BUTTON })).toHaveCount(0)

  // Panel: presupuesto ganado y factura con la descripción acordada.
  await page.goto(`/admin/presupuestos/${quote.id}`)
  await expect(page.getByText('Ganado', { exact: true }).first()).toBeVisible()
  await page.goto(`/admin/pedidos/${orderId}`)
  await page.getByRole('button', { name: 'Emitir factura' }).click()
  await page.getByRole('button', { name: 'Confirmar emisión' }).click()
  await expect(page.getByText(/F-\d{4}-\d{4}/).first()).toBeVisible()

  const invoicePath = `/pedido/${orderId}/factura`
  const response = await client.goto(`${invoicePath}?t=${orderUrl.searchParams.get('t')}`)
  expect(response?.status()).toBe(200)
  const sheet = client.getByRole('article').or(client.getByRole('region', { name: /^Factura/ })).first()
  await expect(sheet).toContainText('50 camisetas con el escudo del club')
  await expect(sheet).toContainText('G12345678')
  await expect(sheet).toContainText(/634,90\s€/)
  await noViolations(client)
  // Sin el token correcto la factura no existe para nadie.
  expect((await client.goto(`${invoicePath}?t=${'a'.repeat(28)}`))?.status()).toBe(404)
  expect((await client.goto(invoicePath))?.status()).toBe(404)
  await context.close()
})

test('si la propuesta cambia con la página abierta, no se acepta a ciegas', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const email = uniqueEmail('cambio')
  const quote = await requestQuote(page, email)
  const path = await sendProposal(page, quote.id)
  const context = await browser.newContext({ baseURL: baseURL(), locale: 'es-ES' })
  const client = await context.newPage()
  await client.goto(path)
  await fillCustomer(client, email)
  await client.getByLabel('Código postal').fill('28001')
  await client.getByLabel(/NIF/).fill('G12345678')
  await acceptConsents(client)

  await page.getByLabel('Coste de envío (€)').fill('20')
  await page.getByRole('button', { name: 'Guardar borrador' }).click()
  await expect(page.getByText(/guardad/i).first()).toBeVisible()

  await client.getByRole('button', { name: PAY_BUTTON }).click()
  await expect(client.getByRole('alert').filter({ hasText: 'Hemos actualizado esta propuesta' })).toBeVisible()
  await expect(client.getByRole('complementary', { name: 'La propuesta' })).toContainText(/645,00\s€/)
  // Los datos ya escritos se conservan: basta con volver a confirmar.
  await client.getByRole('button', { name: PAY_BUTTON }).click()
  await client.waitForURL(/\/pedido\/[a-z0-9]+\?t=/)
  await expect(client.locator('dt:text-is("Total") + dd')).toHaveText('645,00 €')
  await context.close()
})

test('el enlace del presupuesto sin el token correcto responde 404', async ({ page }) => {
  const quote = await requestQuote(page, uniqueEmail('token'))
  expect((await page.goto(`/presupuesto/${quote.id}`))?.status()).toBe(404)
  expect((await page.goto(`/presupuesto/${quote.id}?t=${'a'.repeat(28)}`))?.status()).toBe(404)
  const api = await page.request.post(`/api/quotes/${quote.id}/accept`, { data: { token: 'a'.repeat(28) } })
  expect(api.status()).toBe(404)
})
