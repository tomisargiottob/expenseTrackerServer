// Las ventas pasan a tener un canal. Se puede volver a ejecutar si se corta por la mitad
const TIENDANUBE = 'tiendanube'

const dropIndex = async (collection, name) => {
    try {
        await collection.dropIndex(name)
    } catch (err) {
        // 26 y 27: la colección o el índice no existen
        if (![26, 27].includes(err.code)) throw err
    }
}

export const up = async (db) => {
    const invoices = db.collection('invoices')
    // Primero la clave, que es la que impide facturar dos veces. Las rechazadas no tienen
    await invoices.updateMany(
        { tiendanubeOrder: { $exists: true }, saleKey: { $exists: true, $not: /^tiendanube:/ } },
        [{ $set: { saleKey: { $concat: [`${TIENDANUBE}:`, '$saleKey'] } } }],
    )
    await invoices.updateMany({ tiendanubeOrder: { $exists: true } }, [
        { $set: { saleOrder: {
            channel: TIENDANUBE,
            accountId: '$tiendanubeOrder.storeId',
            orderId: '$tiendanubeOrder.orderId',
            number: '$tiendanubeOrder.number',
        } } },
        { $unset: 'tiendanubeOrder' },
    ])
    await dropIndex(invoices, 'tiendanubeOrder.orderId_1')

    const stores = db.collection('tiendanubestores')
    for (const { storeId, ...store } of await stores.find().toArray()) {
        await db.collection('salesaccounts').updateOne(
            { channel: TIENDANUBE, accountId: storeId },
            { $setOnInsert: store },
            { upsert: true },
        )
    }
    await stores.deleteMany({})
}

export const down = async (db) => {
    const invoices = db.collection('invoices')
    await invoices.updateMany({ 'saleOrder.channel': TIENDANUBE, saleKey: /^tiendanube:/ }, [
        { $set: { saleKey: { $substrCP: ['$saleKey', TIENDANUBE.length + 1, { $strLenCP: '$saleKey' }] } } },
    ])
    await invoices.updateMany({ 'saleOrder.channel': TIENDANUBE }, [
        { $set: { tiendanubeOrder: {
            storeId: '$saleOrder.accountId',
            orderId: '$saleOrder.orderId',
            number: '$saleOrder.number',
        } } },
        { $unset: 'saleOrder' },
    ])

    const accounts = db.collection('salesaccounts')
    const saved = accounts.find({ channel: TIENDANUBE }, { projection: { channel: 0 } })
    for (const { accountId, ...account } of await saved.toArray()) {
        await db.collection('tiendanubestores').updateOne({ storeId: accountId }, { $setOnInsert: account }, { upsert: true })
    }
    await accounts.deleteMany({ channel: TIENDANUBE })
}
