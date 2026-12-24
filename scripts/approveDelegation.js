// Habilita a una cuenta de Facturama a facturar con un CUIT que nos delegó "Facturación Electrónica".
//
// Antes de aprobar:
// 1. Comprobar que quien lo pide es el dueño del CUIT, con la constancia F3283/E que le dio ARCA al delegar.
//    Sin este control, cualquiera podría facturar a nombre de otro cliente que ya nos delegó.
// 2. Aceptar la delegación en ARCA, en "Aceptación de Designación".
//
// Ver las pendientes: npm run approve-delegation
// Aprobar una:        npm run approve-delegation -- --cuit 20111111112 --email cliente@ejemplo.com
import mongoose from 'mongoose'
import '../src/dbConnect'
import cuitModel from '../src/models/invoicer/Cuit'
import userModel from '../src/models/User'

const args = process.argv.slice(2)
const option = (name) => {
    const index = args.indexOf(`--${name}`)
    return index === -1 ? '' : (args[index + 1] || '').trim()
}
const onlyDigits = (text) => text.replace(/\D/g, '')

const cuit = onlyDigits(option('cuit'))
const email = option('email').toLowerCase()

const getPending = async () => {
    const cuits = await cuitModel.find({ delegated: true, delegationApprovedAt: null }).select('cuit fullname organization')
    const users = await userModel.find({ organization: { $in: cuits.map(({ organization }) => organization) } }).select('email organization')
    return cuits.map((item) => ({
        id: item._id,
        cuit: item.cuit,
        fullname: item.fullname,
        emails: users.filter(({ organization }) => organization === item.organization).map((user) => user.email.toLowerCase()),
    }))
}

try {
    const pending = await getPending()
    if (!cuit && !email) {
        console.log(pending.length ? 'Delegaciones sin aprobar:' : 'No hay delegaciones sin aprobar')
        pending.forEach((item) => console.log(`${item.cuit}  ${item.fullname}  ${item.emails.join(', ')}`))
    } else if (cuit.length !== 11 || !email) {
        throw new Error('Indicá --cuit con los 11 dígitos y --email con el correo de la cuenta')
    } else {
        const found = pending.find((item) => onlyDigits(item.cuit) === cuit && item.emails.includes(email))
        if (!found) throw new Error('Esa cuenta no tiene ese CUIT sin aprobar')
        await cuitModel.updateOne({ _id: found.id }, { delegationApprovedAt: new Date() })
        console.log(`Listo: ${email} ya puede facturar con ${found.cuit} (${found.fullname})`)
    }
} catch (err) {
    console.error(err.message)
    process.exitCode = 1
} finally {
    await mongoose.disconnect()
}
