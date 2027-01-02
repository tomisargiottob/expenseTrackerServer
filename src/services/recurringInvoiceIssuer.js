import mongoose from 'mongoose'
import { FINAL_CONSUMER_RECIPIENT } from '../constants/AFIP'
import { BATCH_SOURCE, MAX_BATCH_ITEMS } from '../constants/invoiceBatches'
import { convertDateToDDMMAAAASeparated, toArgentineDay } from '../utils/dates'
import InvoiceBatchStore, { BatchInProgressError } from './invoiceBatchStore'
import RecurringInvoiceStore from './recurringInvoiceStore'

export const getRecipient = ({ name, documentType, document, vatCondition }) => ({
    destinatary: name,
    destinataryDocumentType: documentType,
    destinataryDocument: document || FINAL_CONSUMER_RECIPIENT.destinataryDocument,
    destinataryVatCondition: vatCondition,
})

// Los datos que tiene hoy el cliente: pudo corregirse desde que se generó la factura. Los importes no cambian
export const withCustomer = (invoiceData, customer) => ({ ...invoiceData, ...(customer && getRecipient(customer)) })

// Emite en segundo plano las facturas de un CUIT que siguen en ese estado. Devuelve cuántas son.
// Puede fallar con BatchInProgressError: el CUIT solo tiene una carga a la vez
export const issueRuns = async ({ cuit, organization, createdBy }, ids, status) => {
    const _id = new mongoose.Types.ObjectId()
    const runs = await RecurringInvoiceStore.claim(cuit, ids.slice(0, MAX_BATCH_ITEMS), status, _id)
    if (!runs.length) return 0
    const customers = await RecurringInvoiceStore.findCustomers(cuit, runs.map(({ customer }) => customer))
    const date = toArgentineDay(new Date())
    try {
        await InvoiceBatchStore.create({
            _id,
            organization,
            cuit,
            createdBy,
            source: BATCH_SOURCE.RECURRING,
            date,
            items: runs.map((run) => {
                const invoiceData = withCustomer(run.invoiceData, customers.get(String(run.customer)))
                return {
                    _id: run._id,
                    label: `${invoiceData.destinatary}, del ${convertDateToDDMMAAAASeparated(run.scheduledFor)}`,
                    invoiceData: { ...invoiceData, date },
                }
            }),
        })
    } catch (err) {
        // Con otro error, la carga pudo haberse creado: se resuelve en recurringInvoiceScheduler.js
        if (err instanceof BatchInProgressError) await RecurringInvoiceStore.release(_id)
        throw err
    }
    return runs.length
}
