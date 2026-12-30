import forge from 'node-forge'
import { creditTypes } from '../constants/AFIP'
import cuitModel from '../models/invoicer/Cuit'
import invoiceModel from '../models/invoicer/Invoice'
import { getVatTypes, roundDecimals } from '../utils/invoiceTotals'
import { withIssuer } from '../utils/issuer'
import { getCurrentMonth, getPeriodRange, getVatDueDate, getVatPeriod } from '../utils/vatPeriod'
import BalanceService from './balanceService'
import CuitService from './cuitService'
import PurchaseVatService from './purchaseVatService'
import RecurringInvoiceStore from './recurringInvoiceStore'

// Los comprobantes C no discriminan IVA
const VAT_INVOICE_TYPES = ['A', 'B', 'NOTA_CREDITO_A', 'NOTA_CREDITO_B']

// El débito fiscal de un mes, { [cuitId]: importe }. Las notas de crédito restan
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
        const month = getPeriodRange(getCurrentMonth(now))
        const period = getVatPeriod(now)
        const isRegistered = ({ registerType }) => registerType === 'RESPONSABLE_INSCRIPTO'
        const registered = cuits.filter(isRegistered)

        const [billed, monthVats, salesVats, purchases, countInvoices, expirations, invoicesToApprove] = await Promise.all([
            BalanceService.getLastYearTotals(cuitIds),
            getMonthVats(registered, month),
            getMonthVats(registered, getPeriodRange(period)),
            PurchaseVatService.getByCuit(registered.map(({ _id }) => _id), period),
            countInvoicesToReview(cuitIds, month),
            getCertificateExpirations(cuits.filter(({ delegated }) => !delegated)),
            RecurringInvoiceStore.countRunsToApprove(cuitIds),
        ])

        return cuits.map((cuit) => {
            const id = String(cuit._id)
            return {
                ...cuit,
                billed: billed[id] ?? 0,
                // TODO: quitar cuando ya nadie use la versión de la app que mostraba el IVA del mes en curso
                monthVat: isRegistered(cuit) ? monthVats[id] ?? 0 : null,
                // El período de IVA que hay que presentar. Los monotributistas no tienen
                vatReturn: isRegistered(cuit) ? {
                    period,
                    dueDate: getVatDueDate(period, cuit),
                    sales: salesVats[id] ?? 0,
                    purchases: purchases[id] ?? null,
                } : null,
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
