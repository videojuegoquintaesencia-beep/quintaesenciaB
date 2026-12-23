import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { readCart } from './helpers/cart'

const openTemplates = async (page: Page, product = 'camiseta') => {
  await page.goto(`/personalizar/${product}`)
  await page.getByRole('tab', { name: 'Plantillas' }).click()
  await expect(page.getByRole('list', { name: 'Plantillas disponibles' })).toBeVisible()
}

test.describe('plantillas del personalizador', () => {
  test('aplicar una deja su texto listo para cambiar, pone precio y se deshace de un solo paso', async ({ page }) => {
    await openTemplates(page)
    await page.getByRole('button', { name: /Aplicar la plantilla «El cumple de…»/ }).click()
    const content = page.getByLabel('Contenido')
    await expect(content).toHaveValue('TU NOMBRE')
    await expect(content).toBeFocused()
    await content.fill('MARTA')
    await expect(content).toHaveValue('MARTA')
    const add = page.getByRole('button', { name: 'Añadir al carrito' }).filter({ visible: true }).first()
    await expect(add).toBeEnabled()

    await page.getByRole('button', { name: 'Deshacer' }).filter({ visible: true }).first().click() // el texto
    await page.getByRole('button', { name: 'Deshacer' }).filter({ visible: true }).first().click() // la plantilla entera
    await expect(add).toBeDisabled()
  })

  test('el filtro por ocasión reduce la lista y las miniaturas se dibujan', async ({ page }) => {
    await openTemplates(page, 'gorra')
    const cards = page.getByRole('list', { name: 'Plantillas disponibles' }).getByRole('listitem')
    const total = await cards.count()
    await page.getByRole('button', { name: 'Humor', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Humor', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await cards.count()).toBeLessThan(total)
    // Se dibujan al acercarse a la pantalla: en móvil hay que desplazarse hasta la lista.
    await cards.first().scrollIntoViewIfNeeded()
    await expect(cards.first().locator('img[src^="data:image/"]')).toBeVisible()
  })

  test('con un diseño empezado pregunta antes de sustituirlo, y cancelar no toca nada', async ({ page }) => {
    await openTemplates(page)
    await page.getByRole('button', { name: /Aplicar la plantilla «El cumple de…»/ }).click()
    await expect(page.getByLabel('Contenido')).toHaveValue('TU NOMBRE')
    await page.getByRole('tab', { name: 'Plantillas' }).click()
    await page.getByRole('button', { name: /Aplicar la plantilla «Nivel desbloqueado»/ }).click()
    const dialog = page.getByRole('dialog', { name: /¿Aplicar «Nivel desbloqueado»\?/ })
    await dialog.getByRole('button', { name: 'Cancelar' }).click()
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: /Aplicar la plantilla «Nivel desbloqueado»/ }).click()
    await dialog.getByRole('button', { name: 'Sustituir mi diseño' }).click()
    await expect(page.getByLabel('Contenido')).toHaveValue('30')
  })

  test('desde la ficha se llega al editor con la plantilla aplicada y se puede comprar', async ({ page }) => {
    await page.goto('/productos/tazas-personalizadas')
    const link = page.locator('a[href*="/personalizar/taza?plantilla="]').first()
    await link.click()
    await expect(page).toHaveURL(/\/personalizar\/taza/)
    await expect(page.getByLabel('Contenido')).not.toHaveValue('')
    // El parámetro se quita: recargar no vuelve a aplicar la plantilla encima.
    await expect(page).not.toHaveURL(/plantilla=/)
    await page.getByRole('button', { name: 'Añadir al carrito' }).filter({ visible: true }).first().click()
    await expect(page.getByText('¡Añadido al carrito!')).toBeVisible({ timeout: 30_000 })
    const [line] = await readCart(page)
    expect(line?.productId).toBe('taza')
    expect(Object.keys(line?.printFiles ?? {})).toEqual(['envolvente'])
  })

  test('una plantilla inventada en la dirección se ignora', async ({ page }) => {
    await page.goto('/personalizar/camiseta?plantilla=no-existe')
    await expect(page.getByRole('tab', { name: 'Plantillas' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Añadir al carrito' }).filter({ visible: true }).first()).toBeDisabled()
  })
})
