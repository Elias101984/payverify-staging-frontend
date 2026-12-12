export type CatalogItem = { id: number; externalId: string; name: string; unitPrice: string | number; stockQuantity: number | null; soldQuantity?: string | number };

export function parseCatalogCsv(csv: string) {
    const rows = csv.trim().split(/\r?\n/);
    const header = rows.shift()?.replace(/^\uFEFF/, '').trim();
    if (header !== 'externalId,name,unitPrice,stockQuantity') {
        throw new Error('Use the CSV header externalId,name,unitPrice,stockQuantity.');
    }
    return rows.filter(row => row.trim()).map((row, index) => {
        if (!/^(?:"(?:[^"]|"")*"|[^",]*)(?:,(?:"(?:[^"]|"")*"|[^",]*)){3}$/.test(row)) {
            throw new Error(`Invalid CSV on row ${index + 2}.`);
        }
        const [externalId, name, price, stock] = Array.from(
            row.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))/g),
            match => (match[1]?.replaceAll('""', '"') ?? match[2]).trim()
        );
        if (!price) throw new Error(`Price is required on row ${index + 2}.`);
        return { externalId, name, unitPrice: Number(price), stockQuantity: stock ? Number(stock) : null };
    });
}
