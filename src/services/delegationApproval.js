import cuitModel from '../models/invoicer/Cuit'
import userModel from '../models/User'

// Los que se agregaron por delegación y los que tienen certificado propio y pidieron pasarse
const PENDING = { delegationApprovedAt: null, $or: [{ delegated: true }, { delegationRequestedAt: { $ne: null } }] }

const onlyDigits = (text) => text.replace(/\D/g, '')

export const getPendingDelegations = async () => {
    const cuits = await cuitModel.find(PENDING).select('cuit fullname organization delegated')
    const users = await userModel.find({ organization: { $in: cuits.map(({ organization }) => organization) } }).select('email organization')
    return cuits.map((item) => ({
        id: item._id,
        cuit: item.cuit,
        fullname: item.fullname,
        hasCertificate: !item.delegated,
        emails: users.filter(({ organization }) => organization === item.organization).map((user) => user.email.toLowerCase()),
    }))
}

// Recién acá un CUIT con certificado propio deja de usarlo. Sus facturas y balances no cambian
export const approveDelegation = async (cuit, email) => {
    const pending = await getPendingDelegations()
    const found = pending.find((item) => onlyDigits(item.cuit) === onlyDigits(cuit) && item.emails.includes(email.toLowerCase()))
    if (!found) throw new Error('Esa cuenta no tiene ese CUIT sin aprobar')
    await cuitModel.updateOne(
        { _id: found.id },
        { $set: { delegated: true, delegationApprovedAt: new Date() }, $unset: { delegationRequestedAt: 1 } },
    )
    return found
}
