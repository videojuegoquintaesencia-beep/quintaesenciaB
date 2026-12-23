import { describe, expect, it } from 'vitest'
import { PRODUCTS, allAreas, isDarkSurface } from '@/config/products'
import { layerBounds, parseDesign, type Layer } from '@/lib/design'
import { priceLine } from '@/lib/pricing'
import { getSticker } from '@/lib/stickers'
import { FEATURED_TEMPLATES, TEMPLATES, TEMPLATE_OCCASIONS, featuredTemplates, getTemplate, mainArea, templateFits, templatesFor } from '@/lib/templates'

/** Todas las combinaciones producto × color × plantilla en la zona principal. */
const cases = PRODUCTS.flatMap((product) =>
  templatesFor(product.id).map((template) => ({ product, template, nombre: `${product.id} / ${template.id}` })),
)

describe('catálogo de plantillas', () => {
  it('los ids son únicos, tienen nombre y su ocasión existe', () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length)
    const occasions = new Set(TEMPLATE_OCCASIONS.map((o) => o.id))
    for (const t of TEMPLATES) {
      expect(t.name.trim(), t.id).not.toBe('')
      expect(occasions.has(t.occasion), t.id).toBe(true)
    }
  })

  it('cada ocasión tiene alguna plantilla en cada producto (un filtro nunca sale vacío)', () => {
    for (const product of PRODUCTS)
      for (const o of TEMPLATE_OCCASIONS)
        expect(templatesFor(product.id).some((t) => t.occasion === o.id), `${product.id} / ${o.id}`).toBe(true)
  })

  it('las destacadas de cada ficha existen y sirven para ese producto', () => {
    for (const product of PRODUCTS) {
      expect(featuredTemplates(product.id)).toHaveLength(FEATURED_TEMPLATES[product.id].length)
      for (const id of FEATURED_TEMPLATES[product.id]) {
        const t = getTemplate(id)
        expect(t && templateFits(t, product.id), `${product.id} / ${id}`).toBe(true)
      }
    }
  })

  it('un id desconocido no devuelve nada (?plantilla= con basura)', () => {
    expect(getTemplate('no-existe')).toBeUndefined()
    expect(getTemplate('')).toBeUndefined()
  })
})

describe.each(cases)('$nombre', ({ product, template }) => {
  const area = mainArea(product)

  it('en todos los colores: diseño válido, con un texto editable, dentro de la zona y con precio', () => {
    for (const color of product.colors) {
      const layers = template.build(product, color.id, area)
      expect(layers.length).toBeGreaterThan(0)
      const text = layers.find((l) => l.type === 'text')
      expect(text?.type === 'text' && text.text.trim() !== '', `texto editable en ${color.id}`).toBe(true)

      const design = { v: 1 as const, productId: product.id, colorId: color.id, areas: { [area.id]: { layers } } }
      const parsed = parseDesign(design)
      expect(parsed.ok, `${color.id}: ${parsed.ok ? '' : parsed.error}`).toBe(true)

      for (const l of layers) {
        const b = layerBounds(l)
        // 0,3 cm de margen: fuera del editor los textos se miden con una aproximación de cada tipografía.
        expect(b.x0, `${l.id} por la izquierda`).toBeGreaterThanOrEqual(-0.3)
        expect(b.y0, `${l.id} por arriba`).toBeGreaterThanOrEqual(-0.3)
        expect(b.x1, `${l.id} por la derecha`).toBeLessThanOrEqual(area.widthCm + 0.3)
        expect(b.y1, `${l.id} por abajo`).toBeLessThanOrEqual(area.heightCm + 0.3)
        if (l.type === 'sticker') expect(getSticker(l.stickerId), l.stickerId).toBeDefined()
      }
      const price = priceLine({ productId: product.id, colorId: color.id, sizes: { [product.sizes[0]!.id]: 1 }, design })
      expect(price.ok).toBe(true)
    }
  })
})

/** ¿Hay algo del mismo color que la prenda y sin contorno que lo separe? Sería invisible. */
function invisible(layers: Layer[], hex: string): Layer[] {
  const same = (c: string | undefined) => c?.toLowerCase() === hex.toLowerCase()
  return layers.filter((l) => (l.type === 'text' ? same(l.fill) && !(l.strokeCm && l.strokeCm > 0) : l.type === 'sticker' && same(l.fill)))
}

it('ninguna plantilla se confunde con la prenda, tampoco sobre colores oscuros', () => {
  for (const { product, template } of cases) {
    // En la taza el color solo pinta interior y asa: el cuerpo siempre es blanco.
    for (const color of product.colors) {
      const surface = product.id === 'taza' ? '#FFFFFF' : color.hex
      expect(invisible(template.build(product, color.id, mainArea(product)), surface), `${product.id} ${color.id} / ${template.id}`).toEqual([])
    }
  }
  expect(isDarkSurface(PRODUCTS[0]!, 'negro')).toBe(true)
})

it('también caben en las zonas secundarias (pecho, lateral, espalda)', () => {
  for (const { product, template } of cases)
    for (const area of allAreas(product))
      for (const l of template.build(product, product.colors[0]!.id, area)) {
        const b = layerBounds(l)
        expect(b.x0 >= -0.3 && b.y0 >= -0.3 && b.x1 <= area.widthCm + 0.3 && b.y1 <= area.heightCm + 0.3, `${product.id}/${area.id}/${template.id}`).toBe(true)
      }
})
