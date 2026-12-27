// Los datos del CUIT que lleva un comprobante. Se guardan en cada uno para que editar el CUIT no cambie los ya emitidos
const issuerFields = ['fullname', 'address', 'registerType', 'salePoint', 'initAct', 'vat']

export const getIssuer = (cuit) => Object.fromEntries(issuerFields.map((name) => [name, cuit[name]]))

// Sin emisor guardado, el CUIT no se editó desde que se emitió el comprobante
export const withIssuer = (cuit, { issuer }) => (issuer ? { ...cuit, ...issuer } : cuit)
