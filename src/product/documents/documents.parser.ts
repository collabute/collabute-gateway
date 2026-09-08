import { BadRequestException } from '@nestjs/common';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';

export const DOCUMENT_CAPABILITIES = {
  extensions: ['.pdf', '.docx', '.txt', '.md', '.csv'],
  maxBytes: 10 * 1024 * 1024,
  maxFiles: 5,
};
export interface ParsedSection {
  index: number;
  label: string;
  content: string;
}
export function documentType(name: string, bytes: Buffer): string {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  if (!DOCUMENT_CAPABILITIES.extensions.includes(ext))
    throw new BadRequestException('Supported formats: PDF, DOCX, TXT, Markdown and CSV.');
  if (!bytes.length || bytes.length > DOCUMENT_CAPABILITIES.maxBytes)
    throw new BadRequestException('Choose a non-empty file smaller than 10 MB.');
  if (ext === '.pdf') {
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))
      throw new BadRequestException('This file is not a valid PDF.');
    return 'application/pdf';
  }
  if (ext === '.docx') {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b)
      throw new BadRequestException('This file is not a valid DOCX.');
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (bytes.includes(0))
    throw new BadRequestException('This file contains binary data. Upload a UTF-8 text document.');
  return ext === '.csv' ? 'text/csv' : ext === '.md' ? 'text/markdown' : 'text/plain';
}
export async function parseDocument(bytes: Buffer, mediaType: string) {
  let pages: { label: string; content: string }[];
  let warning = '';
  if (mediaType === 'application/pdf') {
    const parser = new PDFParse({ data: new Uint8Array(bytes) });
    try {
      const result = await parser.getText();
      pages = result.pages.map((page) => ({ label: `Page ${page.num}`, content: page.text }));
      if (pages.some((page) => !page.content.trim()))
        warning = 'Some pages could not be read. Scanned pages need a searchable text layer.';
    } finally {
      await parser.destroy();
    }
  } else if (mediaType.includes('wordprocessingml')) {
    const result = await mammoth.extractRawText({ buffer: bytes });
    pages = [{ label: 'Document', content: result.value }];
    if (result.messages.length)
      warning = 'Some document content could not be extracted. Review the preview.';
  } else {
    try {
      pages = [
        { label: 'Document', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) },
      ];
    } catch {
      throw new Error('Save this document with UTF-8 encoding and upload it again.');
    }
  }
  if (pages.reduce((n, page) => n + page.content.length, 0) > 1_000_000)
    throw new Error('This document contains too much text. Split it into smaller documents.');
  const sections: ParsedSection[] = [];
  for (const page of pages) {
    for (let offset = 0; offset < page.content.length; offset += 3600) {
      const content = page.content
        .slice(offset, offset + 4000)
        .replaceAll('\u0000', '') // PDF/DOCX extraction leaves NUL characters behind
        .trim();
      if (content)
        sections.push({
          index: sections.length,
          label: page.label === 'Document' ? `Section ${sections.length + 1}` : page.label,
          content,
        });
    }
  }
  if (!sections.length)
    throw new Error('No readable text found. Upload a searchable PDF or a text document.');
  return { sections, warning };
}
