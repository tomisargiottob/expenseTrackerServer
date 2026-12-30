export const BATCH_SOURCE = {
    SPREADSHEET: 'SPREADSHEET',
    SALES: 'SALES',
}

export const BATCH_STATUS = {
    QUEUED: 'QUEUED',
    RUNNING: 'RUNNING',
    FINISHED: 'FINISHED',
    // Quedaron facturas sin emitir: la detuvo el usuario o no pudimos seguir. En ese caso, el motivo está en error
    STOPPED: 'STOPPED',
}

export const ITEM_STATUS = {
    QUEUED: 'QUEUED',
    PROCESSING: 'PROCESSING',
    PROCESSED: 'PROCESSED',
    REJECTED: 'REJECTED',
    // No sabemos si AFIP la emitió. El usuario la puede verificar desde la factura
    PENDING: 'PENDING',
    SKIPPED: 'SKIPPED',
}

export const MAX_BATCH_ITEMS = 1000
