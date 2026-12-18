import { extractText, getDocumentProxy } from 'unpdf'

// Returns the text of each page of a PDF (empty strings for pages without a text layer).
export async function pdfPages(data: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(data, { verbosity: 0 })
  const { text } = await extractText(pdf, { mergePages: false })
  return text
}
