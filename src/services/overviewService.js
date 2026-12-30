import forge from 'node-forge'
import { creditTypes } from '../constants/AFIP'
import cuitModel from '../models/invoicer/Cuit'
import invoiceModel from '../models/invoicer/Invoice'
import { toArgentineDay } from '../utils/dates'
import { getVatTypes, roundDecimals } from '../utils/invoiceTotals'
import { withIssuer } from '../utils/issuer'
import BalanceService from './balanceService'
import CuitService from './cuitService'
import RecurringInvoiceStore from './recurringInvoiceStore'

// Los comprobantes C no discriminan IVA
const VAT_INVOICE_TYPES = ['A', 'B', 'NOTA_CREDITO_A', 'NOTA_CREDITO_B']

// El mes en curso en Argentina. Las fechas de las facturas son días guardados como medianoche UTC
const getMonthRange = (now) => {
    const today = toArgentineDay(now)
    const getMonthStart = (offset) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1))
    return { $gte: getMonthStart(0), $lt: getMonthStart(1) }
}

// El débito fiscal del mes, { [cuitId]: importe }. Las notas de crédito restan
const getMonthVats = async (cuits, date) => {
    if (!cuits.length) return {}
    const cuitsById = Object.fromEntries(cuits.map((cuit) => [String(cuit._id), cuit]))
    const invoices = await invoiceModel
        .find({ cuit: { $in: Object.keys(cuitsById) }, status: 'PROCESSED', date, invoiceType: { $in: VAT_INVOICE_TYPES } })
        .select('cuit invoiceType items issuer')
        .lean()
    return invoices.reduce((vats, invoice) => {
        const { totalIva } = getVatTypes(invoice.items, withIssuer(cuitsById[invoice.cuit], invoice))
        const vat = creditTypes.includes(invoice.invoiceType) ? -totalIva : totalIva
        return { ...vats, [invoice.cuit]: roundDecimals((vats[invoice.cuit] ?? 0) + vat) }
    }, {})
}

// Las pendientes de cualquier fecha, porque AFIP pudo haberlas emitido, y las rechazadas del mes.
// Las v1 no guardan los ítems: no hay con qué comparar la respuesta de AFIP, y no se pueden verificar
const countInvoicesToReview = async (cuitIds, date) => {
    const counts = await invoiceModel.aggregate([
        // aggregate no convierte los tipos: el CUIT se guarda como texto
        { $match: { cuit: { $in: cuitIds }, $or: [{ status: 'PENDING', version: { $ne: 'v1' } }, { status: 'REJECTED', date }] } },
        { $group: { _id: { cuit: '$cuit', status: '$status' }, count: { $sum: 1 } } },
    ])
    return (cuitId, status) => counts.find(({ _id }) => _id.cuit === cuitId && _id.status === status)?.count ?? 0
}

const getExpiration = (certificate) => {
    try {
        return forge.pki.certificateFromPem(certificate).validity.notAfter
    } catch (err) {
        return null
    }
}

// Cuándo vence el certificado propio de cada CUIT, { [cuitId]: fecha }. Del certificado no sale nada más
const getCertificateExpirations = async (cuits) => {
    if (!cuits.length) return {}
    const withCertificate = await cuitModel.find({ _id: { $in: cuits.map(({ _id }) => _id) } }).select('certificate').lean()
    return Object.fromEntries(withCertificate.map(({ _id, certificate }) => [String(_id), getExpiration(certificate)]))
}

class OverviewService {
    // El estado de todos los CUIT de la cuenta. No consulta a ARCA: una falla de conexión se ve recién al entrar al CUIT
    static async getOverview(organization, now = new Date()) {
        const cuits = await CuitService.all({ organization })
        if (!cuits.length) return []
        const cuitIds = cuits.map(({ _id }) => String(_id))
        const month = getMonthRange(now)
        const isRegistered = ({ registerType }) => registerType === 'RESPONSABLE_INSCRIPTO'

        const [billed, monthVats, countInvoices, expirations, invoicesToApprove] = await Promise.all([
            BalanceService.getLastYearTotals(cuitIds),
            getMonthVats(cuits.filter(isRegistered), month),
            countInvoicesToReview(cuitIds, month),
            getCertificateExpirations(cuits.filter(({ delegated }) => !delegated)),
            RecurringInvoiceStore.countRunsToApprove(cuitIds),
        ])

        return cuits.map((cuit) => {
            const id = String(cuit._id)
            return {
                ...cuit,
                billed: billed[id] ?? 0,
                monthVat: isRegistered(cuit) ? monthVats[id] ?? 0 : null,
                pendingInvoices: countInvoices(id, 'PENDING'),
                rejectedInvoices: countInvoices(id, 'REJECTED'),
                invoicesToApprove: invoicesToApprove[id] ?? 0,
                certificateExpiresAt: expirations[id] ?? null,
                // Quien pidió pasarse a la delegación sigue facturando con su certificado: no le falta nada
                delegationPending: Boolean(cuit.delegated && !cuit.delegationApprovedAt),
            }
        })
    }
}

export default OverviewService
