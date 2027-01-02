export const SCHEDULE_UNIT = {
    WEEK: 'WEEK',
    MONTH: 'MONTH',
}

// Se repite en el frontend (layouts/RecurringInvoices/schedule.ts)
export const MAX_INTERVAL = 12

// La factura de una fecha
export const RUN_STATUS = {
    TO_APPROVE: 'TO_APPROVE',
    // Se emite sola apenas se pueda
    QUEUED: 'QUEUED',
    // Está en una carga en segundo plano. Ver services/invoiceBatchWorker.js
    ISSUING: 'ISSUING',
    // No sabemos si AFIP la emitió. Nunca se vuelve a emitir sola: el usuario la verifica desde la factura
    UNCONFIRMED: 'UNCONFIRMED',
    ISSUED: 'ISSUED',
    DISCARDED: 'DISCARDED',
}

// Las que todavía no terminaron
export const OPEN_STATUSES = [RUN_STATUS.TO_APPROVE, RUN_STATUS.QUEUED, RUN_STATUS.ISSUING, RUN_STATUS.UNCONFIRMED]
