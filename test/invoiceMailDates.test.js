import test from 'node:test'
import assert from 'node:assert/strict'
import pdf from 'pdf-creator-node'
import MailService from '../src/services/mailingService'

const createMail = async (date) => {
    let data
    let mail
    pdf.create = async (document) => {
        data = document.data
        return Buffer.from('')
    }
    const service = new MailService()
    service.transporter = { sendMail: (options) => { mail = options } }
    await service.createInvoicePDF(
        { date: new Date(date), number: 1, invoiceType: 'C', destinatary: 'Cliente', mailTo: 'cliente@example.com' },
        { fullname: 'Emisor', initAct: new Date('2020-03-01T00:00:00.000Z') })
    const { initAct, perdes, perhas } = data
    return { date: data.date, initAct, perdes, perhas, text: mail.text }
}

// El resultado no puede depender de la zona horaria del servidor
for (const timezone of ['UTC', 'America/Argentina/Buenos_Aires']) {
    test(`invoice mail dates with server in ${timezone}`, async () => {
        process.env.TZ = timezone
        assert.equal(new Date('2026-01-05T00:00:00.000Z').getDate(), timezone === 'UTC' ? 5 : 4)

        for (const date of ['2026-01-05T00:00:00.000Z', '2026-01-05T18:00:00.000Z']) {
            assert.deepEqual(await createMail(date), {
                date: '05/01/2026',
                initAct: '01/03/2020',
                perdes: '01/01/2026',
                perhas: '31/01/2026',
                text: 'Se envía adjunta la factura del día 05/01/2026 emitida a Cliente',
            })
        }

        const firstOfMonth = await createMail('2028-02-01T00:00:00.000Z')
        assert.equal(firstOfMonth.date, '01/02/2028')
        assert.equal(firstOfMonth.perdes, '01/02/2028')
        assert.equal(firstOfMonth.perhas, '29/02/2028')
    })
}
