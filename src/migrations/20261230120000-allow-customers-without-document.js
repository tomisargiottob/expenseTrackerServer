const KEY = { cuit: 1, document: 1 }

const replaceIndex = async (db, options) => {
  const [exists] = await db.listCollections({ name: 'customers' }).toArray()
  if (!exists) return
  const customers = db.collection('customers')
  const index = (await customers.indexes()).find(({ key }) => JSON.stringify(key) === JSON.stringify(KEY))
  if (index) await customers.dropIndex(index.name)
  await customers.createIndex(KEY, { unique: true, ...options })
}

// The unique index has to ignore the customers without document. Same options as in models/invoicer/Customer.js
export const up = (db) => replaceIndex(db, { partialFilterExpression: { document: { $gt: '' } } })

// Fails if a CUIT already has more than one customer without document
export const down = (db) => replaceIndex(db, {})
