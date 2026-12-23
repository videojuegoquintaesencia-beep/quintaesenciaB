/** Formulario de datos, envío y consentimientos: lo comparten el checkout y la aceptación de un presupuesto. */
import { expect, type Page } from '@playwright/test'

export const PAY_BUTTON = 'Pedido con obligación de pago (modo demostración)'

export async function fillCustomer(page: Page, email: string) {
  await page.getByLabel('Nombre y apellidos').fill('Ana Prueba')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Teléfono').fill('600 112 233')
  // El nombre de quien recibe sigue al nombre de contacto hasta que se toque
  await expect(page.getByLabel('Nombre de quien recibe')).toHaveValue('Ana Prueba')
  await page.getByLabel(/^Dirección/).fill('Calle Mayor 1')
  await page.getByLabel('Localidad').fill('Madrid')
}

export async function acceptConsents(page: Page) {
  for (const name of [/acepto las condiciones de venta/, /He leído la política de privacidad/, /derecho de desistimiento/, /Tengo derecho a usar los diseños/]) {
    await page.getByRole('checkbox', { name }).check()
  }
}
