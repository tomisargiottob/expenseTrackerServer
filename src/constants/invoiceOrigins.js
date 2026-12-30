import { MERCADOLIBRE, MERCADOPAGO, TIENDANUBE } from './salesChannels'

// Cómo se hizo la factura. Si sale de una venta, el origen es el canal.
// Los mismos valores que usa el frontend (class/Invoice/types/InvoiceOrigins.ts)
export const MANUAL = 'MANUAL'
export const SPREADSHEET = 'SPREADSHEET'
export const RECURRING = 'RECURRING'

export const invoiceOrigins = [MANUAL, SPREADSHEET, RECURRING, MERCADOPAGO, MERCADOLIBRE, TIENDANUBE]
