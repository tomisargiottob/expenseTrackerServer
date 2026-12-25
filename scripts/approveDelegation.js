// Habilita a una cuenta de Facturama a facturar con un CUIT que nos delegó "Facturación Electrónica".
//
// Antes de aprobar:
// 1. Comprobar que quien lo pide es el dueño del CUIT, con la constancia F3283/E que le dio ARCA al delegar.
//    Sin este control, cualquiera podría facturar a nombre de otro cliente que ya nos delegó.
// 2. Aceptar la delegación en ARCA, en "Aceptación de Designación".
//
// Un CUIT con certificado propio lo sigue usando hasta que se aprueba.
//
// Ver las pendientes: npm run approve-delegation
// Aprobar una:        npm run approve-delegation -- --cuit 20111111112 --email cliente@ejemplo.com
import mongoose from 'mongoose'
import '../src/dbConnect'
import { approveDelegation, getPendingDelegations } from '../src/services/delegationApproval'

const args = process.argv.slice(2)
const option = (name) => {
    const index = args.indexOf(`--${name}`)
    return index === -1 ? '' : (args[index + 1] || '').trim()
}

const cuit = option('cuit').replace(/\D/g, '')
const email = option('email')

try {
    if (!cuit && !email) {
        const pending = await getPendingDelegations()
        console.log(pending.length ? 'Delegaciones sin aprobar:' : 'No hay delegaciones sin aprobar')
        pending.forEach((item) => console.log(`${item.cuit}  ${item.fullname}  ${item.emails.join(', ')}${item.hasCertificate ? '  (pasa de certificado propio a delegación)' : ''}`))
    } else if (cuit.length !== 11 || !email) {
        throw new Error('Indicá --cuit con los 11 dígitos y --email con el correo de la cuenta')
    } else {
        const found = await approveDelegation(cuit, email)
        console.log(`Listo: ${email} ya puede facturar con ${found.cuit} (${found.fullname})`)
    }
} catch (err) {
    console.error(err.message)
    process.exitCode = 1
} finally {
    await mongoose.disconnect()
}
