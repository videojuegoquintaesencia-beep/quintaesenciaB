import { describe, expect, it } from 'vitest'
import { CARRIERS, OTHER_CARRIER, findCarrier, trackingUrlFor } from '@/lib/carriers'
import { writeToUs, writeToUsCapitalized } from '@/lib/contact-text'
import { isQuoteItem, orderItemTitle, quoteLineNote } from '@/lib/order-items'

describe('transportistas', () => {
  it.each(['Correos Express', 'correos express', '  CORREOS   EXPRESS ', 'correos-express'])('reconoce %j', (value) => {
    expect(findCarrier(value)?.id).toBe('correos-express')
  })

  it('"Correos" y "Correos Express" no se confunden', () => {
    expect(findCarrier('Correos')?.id).toBe('correos')
  })

  it.each([null, undefined, '', '   ', OTHER_CARRIER, 'Transportes García'])('sin enlace para %j', (value) => {
    expect(trackingUrlFor(value, 'ABC123')).toBeNull()
  })

  it('sin código o en mano no hay enlace', () => {
    expect(trackingUrlFor('SEUR', '')).toBeNull()
    expect(trackingUrlFor('SEUR', '   ')).toBeNull()
    expect(trackingUrlFor('SEUR', null)).toBeNull()
    expect(trackingUrlFor('Entrega en mano', '123')).toBeNull()
  })

  it('el código se codifica: no puede cambiar la dirección ni colar otros parámetros', () => {
    for (const c of CARRIERS.filter((x) => x.trackingUrl)) {
      const url = new URL(trackingUrlFor(c.name, ' "><script>&x=1#y ')!)
      expect(url.protocol, c.name).toBe('https:')
      expect(url.hash, c.name).toBe('')
      expect(url.searchParams.get('x'), c.name).toBeNull()
      expect([...url.searchParams.values()], c.name).toContain('"><script>&x=1#y')
    }
  })

  it('Nacex separa agencia y albarán cuando vienen los dos', () => {
    expect(trackingUrlFor('Nacex', '0801/12345678')).toContain('agencia_origen=0801&numero_albaran=12345678')
    expect(trackingUrlFor('Nacex', '12345678')).toContain('numero_albaran=12345678')
  })
})

describe('líneas de pedido', () => {
  it('un diseño se titula con producto y color; un presupuesto, con lo acordado', () => {
    expect(orderItemTitle({ productName: 'Camiseta', colorName: 'Blanco' })).toBe('Camiseta · Blanco')
    expect(orderItemTitle({ kind: 'quote', description: ' 60 camisetas del club ', productName: 'Camiseta', colorName: '' })).toBe('60 camisetas del club')
    expect(orderItemTitle({ kind: 'quote', description: '  ', productName: 'Camiseta', colorName: '' })).toBe('Camiseta')
    expect(isQuoteItem({ kind: 'quote' })).toBe(true)
    expect(isQuoteItem({})).toBe(false)
  })

  it('la nota cita el presupuesto si se conoce', () => {
    expect(quoteLineNote('PR-1004')).toBe('Según presupuesto PR-1004')
    expect(quoteLineNote(null)).toBe('Según presupuesto')
  })
})

describe('textos de contacto', () => {
  it('sin email publicado remite a la página de contacto en vez de dejar un hueco', () => {
    expect(writeToUs('hola@tienda.example')).toBe('escríbenos a hola@tienda.example')
    expect(writeToUs('')).toBe('escríbenos desde la página de contacto')
    expect(writeToUsCapitalized('')).toBe('Escríbenos desde la página de contacto')
  })
})
