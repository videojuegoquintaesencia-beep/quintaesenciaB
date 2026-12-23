/**
 * Ajustes del panel que cambian TODA la tienda. Corren en el proyecto «ajustes», después de los demás y en serie
 * (ver playwright.config.ts); cada prueba deja los valores por defecto al terminar.
 */
import type { Page } from '@playwright/test'
import { baseURL, expect, test } from './fixtures'
import { loginAsAdmin } from './helpers/admin'
import { axeAvailable, describeViolations, seriousViolations } from './helpers/axe'
import { buildCartLine, seedCart, uniqueEmail } from './helpers/cart'
import { PAY_BUTTON, acceptConsents, fillCustomer } from './helpers/checkout'

const SECTIONS = ['business', 'contact', 'shipping', 'production', 'pricing']

async function resetAll(page: Page) {
  await loginAsAdmin(page)
  for (const s of SECTIONS) {
    const res = await page.request.delete(`/api/admin/settings/${s}`, { headers: { origin: baseURL() } })
    expect(res.ok(), s).toBe(true)
  }
}

test.beforeEach(async ({ page }) => resetAll(page))
test.afterEach(async ({ page }) => resetAll(page))

const camisetas = (page: Page) => page.getByRole('region', { name: 'Camisetas' })
const total = (page: Page) => page.getByRole('complementary', { name: 'Tu pedido' }).locator('dt', { hasText: /^Total$/ }).locator('xpath=following-sibling::dd[1]')

test('un precio nuevo llega a la ficha, al editor y al checkout abierto, y restablecer lo deshace', async ({ page, browser }) => {
  test.setTimeout(180_000)
  // Un cliente ya está pagando con el precio de siempre.
  const context = await browser.newContext({ baseURL: baseURL(), locale: 'es-ES' })
  const client = await context.newPage()
  await seedCart(client, [await buildCartLine(client.request)], '/checkout')
  await fillCustomer(client, uniqueEmail('precio'))
  await client.getByLabel('Código postal').fill('28001')
  await acceptConsents(client)
  await expect(total(client)).toHaveText('16,35 €')

  await page.goto('/admin/ajustes/precios')
  await camisetas(page).getByLabel('Precio base por unidad').fill('11,90')
  await page.getByRole('button', { name: /^Guardar/ }).click()
  await expect(page.getByRole('status').filter({ hasText: /guardad/i }).first()).toBeVisible()

  // Quien ya estaba pagando no paga un importe que no ha visto: se le avisa y decide.
  await client.getByRole('button', { name: PAY_BUTTON }).click()
  await expect(client.getByRole('alert').filter({ hasText: /ha cambiado mientras lo preparabas: ahora es 19,35\s€/ })).toBeVisible()
  await expect(total(client)).toHaveText('19,35 €')
  await client.getByRole('button', { name: PAY_BUTTON }).click()
  await client.waitForURL(/\/pedido\/[a-z0-9]+\?t=/)
  await expect(client.locator('dt:text-is("Total") + dd')).toHaveText('19,35 €')

  await client.goto('/productos/camisetas-personalizadas')
  await expect(client.getByText(/13,90\s€/).first()).toBeVisible() // desde: 11,90 + 2,00 del escalón más barato
  await client.goto('/personalizar/camiseta')
  await expect(client.getByText(/11,90\s€ por camiseta sin estampar/).filter({ visible: true }).first()).toBeVisible()
  await context.close()

  await page.reload()
  await page.getByRole('button', { name: 'Restablecer valores por defecto' }).click()
  await page.getByRole('button', { name: 'Sí, restablecer' }).click()
  await expect(camisetas(page).getByLabel('Precio base por unidad')).toHaveValue('8,90')
})

test('los datos de contacto y del titular del panel salen en el pie, en contacto y en el aviso legal', async ({ page }) => {
  await page.goto('/admin/ajustes/contacto')
  await page.getByLabel('Email de la tienda').fill('taller@pruebas.example')
  await page.getByLabel('Teléfono').fill('600 000 000')
  await page.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(page.getByRole('status').filter({ hasText: /guardad/i }).first()).toBeVisible()
  await page.goto('/admin/ajustes/negocio')
  await page.getByLabel(/Razón social/).fill('Taller de Pruebas SL')
  await page.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(page.getByRole('status').filter({ hasText: /guardad/i }).first()).toBeVisible()

  await page.goto('/contacto')
  await expect(page.getByRole('main').getByRole('link', { name: /taller@pruebas\.example/ }).first()).toBeVisible()
  await expect(page.getByRole('contentinfo').getByRole('link', { name: /taller@pruebas\.example/ })).toBeVisible()
  await page.goto('/legal/aviso-legal')
  await expect(page.getByRole('main')).toContainText('Taller de Pruebas SL')
})

test('la validación no deja guardar datos que romperían la tienda', async ({ page }) => {
  await page.goto('/admin/ajustes/precios')
  await camisetas(page).getByLabel('Precio base por unidad').fill('doce')
  await page.getByRole('button', { name: /^Guardar/ }).click()
  await expect(camisetas(page).getByLabel('Precio base por unidad')).toHaveAttribute('aria-invalid', 'true')
  // La API valida por su cuenta aunque el navegador se salte el formulario.
  const res = await page.request.post('/api/admin/settings/shipping', { data: { flatCents: -1 }, headers: { origin: baseURL() } })
  expect(res.status()).toBe(400)
  const other = await page.request.post('/api/admin/settings/shipping', { data: {}, headers: { origin: 'https://otra-web.example' } })
  expect(other.status()).toBe(403)
})

test('las páginas de ajustes no tienen fallos graves de accesibilidad', async ({ page }) => {
  test.skip(!axeAvailable, 'axe-core no está instalado')
  for (const path of ['', '/negocio', '/contacto', '/precios', '/envios']) {
    await page.goto(`/admin/ajustes${path}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const found = await seriousViolations(page)
    expect(found, `${path}\n${describeViolations(found)}`).toEqual([])
  }
})
