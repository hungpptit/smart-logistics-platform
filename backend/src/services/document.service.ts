import fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import path from 'path';
import crypto from 'crypto';
import { BadRequestException, NotFoundException } from '../middlewares/error.middleware';

export type DocumentCategory = 'general' | 'driver' | 'customer';

export interface DocumentSummary {
  id: string;
  name: string;
  fileName: string;
  category: DocumentCategory;
}

export interface DocumentDetail extends DocumentSummary {
  content: string;
}

interface ScannedDocumentEntry {
  id: string;
  fileName: string;
  relativePath: string;
  realFilePath: string;
  category: DocumentCategory;
}

const SAFE_DOCUMENT_ID_REGEX = /^doc-[a-f0-9]{12}$/;

export class DocumentService {
  private readonly customKnowledgeDir?: string;

  constructor(customKnowledgeDir?: string) {
    this.customKnowledgeDir = customKnowledgeDir;
  }

  /**
   * Xác định đường dẫn thực tế của thư mục Knowledge dựa trên vị trí module hiện tại,
   * không phụ thuộc vào process.cwd().
   */
  private async resolveKnowledgeRootDir(): Promise<string> {
    const candidates = this.customKnowledgeDir
      ? [path.resolve(this.customKnowledgeDir)]
      : [
          path.resolve(__dirname, 'ai', 'knowledge'),
          path.resolve(__dirname, '../../src/services/ai/knowledge'),
        ];

    for (const candidate of candidates) {
      try {
        await fs.access(candidate, fsConstants.R_OK);
        const stat = await fs.stat(candidate);
        if (stat.isDirectory()) {
          return await fs.realpath(candidate);
        }
      } catch {
        // Tiếp tục kiểm tra candidate tiếp theo
      }
    }

    throw new NotFoundException('Không tìm thấy thư mục tài liệu hệ thống');
  }

  /**
   * Kiểm tra đường dẫn con sau khi resolve có nằm chặt bên trong thư mục gốc hợp lệ hay không.
   */
  private isPathInsideRoot(rootRealDir: string, targetRealPath: string): boolean {
    const normalizedRoot = rootRealDir.endsWith(path.sep) ? rootRealDir : `${rootRealDir}${path.sep}`;
    return targetRealPath.startsWith(normalizedRoot);
  }

  /**
   * Chuẩn hóa ID tài liệu an toàn từ đường dẫn tương đối bên trong Knowledge.
   */
  private buildDocumentId(relativePath: string): string {
    const normalized = relativePath.split(path.sep).join('/');
    const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12);
    return `doc-${hash}`;
  }

  /**
   * Phân loại tài liệu theo thư mục con thực tế trong Knowledge.
   */
  private resolveCategory(relativePath: string): DocumentCategory {
    const segments = relativePath.split(path.sep).filter(Boolean);
    const topDir = (segments[0] || '').toLowerCase();

    if (topDir === 'driver') {
      return 'driver';
    }
    if (topDir === 'customer') {
      return 'customer';
    }
    return 'general';
  }

  /**
   * Trích xuất tên hiển thị của tài liệu trực tiếp từ nội dung Markdown gốc.
   * Không sửa đổi hay ghi đè nội dung file gốc.
   */
  private extractDocumentName(rawContent: string, fileName: string): string {
    const cleanContent = rawContent.replace(/^\uFEFF/, '');
    const withoutFrontmatter = cleanContent.replace(
      /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/,
      ''
    );

    const h1Match = withoutFrontmatter.match(/^#\s+(.+)$/m);
    if (h1Match && h1Match[1]) {
      return h1Match[1].trim();
    }

    const lines = withoutFrontmatter.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || /^[-=*_`]{3,}$/.test(trimmed)) {
        continue;
      }
      const cleaned = trimmed.replace(/^#+\s*/, '').trim();
      if (cleaned) {
        return cleaned.length > 140 ? `${cleaned.slice(0, 137)}...` : cleaned;
      }
    }

    return fileName.replace(/\.md$/i, '');
  }

  /**
   * Duyệt đệ quy thư mục Knowledge bằng fs/promises để lấy tất cả file .md hợp lệ.
   */
  private async scanMarkdownFiles(
    rootRealDir: string,
    currentDir: string
  ): Promise<ScannedDocumentEntry[]> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const collected: ScannedDocumentEntry[] = [];

    for (const entry of entries) {
      // Bỏ qua thư mục/file ẩn (ví dụ: .cache)
      if (entry.name.startsWith('.')) {
        continue;
      }

      const fullEntryPath = path.join(currentDir, entry.name);
      let realEntryPath: string;
      try {
        realEntryPath = await fs.realpath(fullEntryPath);
      } catch {
        continue;
      }

      if (!this.isPathInsideRoot(rootRealDir, realEntryPath)) {
        continue;
      }

      let entryStat;
      try {
        entryStat = await fs.stat(realEntryPath);
      } catch {
        continue;
      }

      if (entryStat.isDirectory()) {
        const nested = await this.scanMarkdownFiles(rootRealDir, realEntryPath);
        collected.push(...nested);
      } else if (entryStat.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const relativePath = path.relative(rootRealDir, realEntryPath);
        collected.push({
          id: this.buildDocumentId(relativePath),
          fileName: entry.name,
          relativePath,
          realFilePath: realEntryPath,
          category: this.resolveCategory(relativePath),
        });
      }
    }

    collected.sort((a, b) =>
      a.relativePath.localeCompare(b.relativePath, 'vi', {
        numeric: true,
        sensitivity: 'base',
      })
    );

    return collected;
  }

  /**
   * Lấy danh sách toàn bộ tài liệu Markdown trực tiếp từ thư mục Knowledge.
   */
  public async getAllDocuments(): Promise<DocumentSummary[]> {
    const rootRealDir = await this.resolveKnowledgeRootDir();
    const entries = await this.scanMarkdownFiles(rootRealDir, rootRealDir);

    const summaries: DocumentSummary[] = [];
    for (const entry of entries) {
      const content = await fs.readFile(entry.realFilePath, 'utf-8');
      summaries.push({
        id: entry.id,
        name: this.extractDocumentName(content, entry.fileName),
        fileName: entry.fileName,
        category: entry.category,
      });
    }

    return summaries;
  }

  /**
   * Lấy nội dung UTF-8 nguyên bản của một tài liệu Markdown theo ID an toàn.
   */
  public async getDocumentById(id: string): Promise<DocumentDetail> {
    if (!id || typeof id !== 'string') {
      throw new BadRequestException('Mã tài liệu không hợp lệ');
    }

    const trimmedId = id.trim();
    if (
      trimmedId.includes('..') ||
      trimmedId.includes('/') ||
      trimmedId.includes('\\') ||
      trimmedId.includes('\0') ||
      trimmedId.includes('%')
    ) {
      throw new BadRequestException('Mã tài liệu chứa ký tự không được phép');
    }

    if (!SAFE_DOCUMENT_ID_REGEX.test(trimmedId)) {
      throw new NotFoundException('Không tìm thấy tài liệu yêu cầu');
    }

    const rootRealDir = await this.resolveKnowledgeRootDir();
    const entries = await this.scanMarkdownFiles(rootRealDir, rootRealDir);
    const matched = entries.find((item) => item.id === trimmedId);

    if (!matched) {
      throw new NotFoundException('Không tìm thấy tài liệu yêu cầu');
    }

    // Kiểm tra lại lần cuối trước khi đọc file
    const realTargetPath = await fs.realpath(matched.realFilePath);
    if (
      !this.isPathInsideRoot(rootRealDir, realTargetPath) ||
      !realTargetPath.toLowerCase().endsWith('.md')
    ) {
      throw new NotFoundException('Không tìm thấy tài liệu yêu cầu');
    }

    const content = await fs.readFile(realTargetPath, 'utf-8');

    return {
      id: matched.id,
      name: this.extractDocumentName(content, matched.fileName),
      fileName: matched.fileName,
      category: matched.category,
      content,
    };
  }
}

export const documentService = new DocumentService();
