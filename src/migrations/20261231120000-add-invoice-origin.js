// The channel is the only origin known for the existing invoices: nothing tells the manual ones from the spreadsheets
export const up = async (db) => {
  await db.collection('invoices').updateMany(
    { 'saleOrder.channel': { $type: 'string' }, origin: { $exists: false }, invoiceType: { $not: /^NOTA/ } },
    [{ $set: { origin: '$saleOrder.channel' } }],
  )
}

export const down = async (db) => {
  await db.collection('invoices').updateMany({}, { $unset: { origin: '' } })
}
