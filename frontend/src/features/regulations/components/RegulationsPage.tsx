import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  BookOpen,
  Search,
  X,
  ChevronDown,
  ChevronRight,
  FileText,
  RefreshCw,
  AlertCircle,
  Truck,
  Users,
  ShieldCheck,
  Loader2,
  FolderOpen,
} from 'lucide-react';
import {
  documentService,
  type DocumentCategory,
  type DocumentDetail,
  type DocumentSummary,
} from '../../../services/document.service';
import { ApiError } from '../../../services/api';
import { MarkdownRenderer } from './MarkdownRenderer';

interface CategoryGroupMeta {
  key: DocumentCategory;
  label: string;
  description: string;
  badgeClass: string;
  icon: React.ReactNode;
}

const CATEGORY_GROUPS: CategoryGroupMeta[] = [
  {
    key: 'general',
    label: 'Tài liệu chung',
    description: 'Quy trình vận hành, hoàn hàng và thông tin hỗ trợ',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    icon: <ShieldCheck size={16} className="text-[#bc0100]" />,
  },
  {
    key: 'driver',
    label: 'Dành cho tài xế',
    description: 'Quy tắc ứng xử, an toàn và hướng dẫn giao nhận',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: <Truck size={16} className="text-amber-600" />,
  },
  {
    key: 'customer',
    label: 'Dành cho khách hàng',
    description: 'Hướng dẫn đặt đơn, hủy đơn và hỏi đáp dịch vụ',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    icon: <Users size={16} className="text-blue-600" />,
  },
];

function normalizeVietnamese(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim();
}

export const RegulationsPage: React.FC = () => {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [isListLoading, setIsListLoading] = useState<boolean>(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<DocumentDetail | null>(null);
  const [isDetailLoading, setIsDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailNotFound, setDetailNotFound] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedGroups, setExpandedGroups] = useState<Record<DocumentCategory, boolean>>({
    general: true,
    driver: true,
    customer: true,
  });
  const [isMobileCatalogOpen, setIsMobileCatalogOpen] = useState<boolean>(true);

  const fetchDocumentDetail = useCallback(async (docId: string) => {
    setIsDetailLoading(true);
    setDetailError(null);
    setDetailNotFound(false);

    try {
      const detail = await documentService.getDocumentById(docId);
      setSelectedDoc(detail);
    } catch (err: unknown) {
      setSelectedDoc(null);
      if (err instanceof ApiError && err.status === 404) {
        setDetailNotFound(true);
        setDetailError('Tài liệu này không tồn tại hoặc đã bị gỡ bỏ khỏi thư mục gốc.');
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Không thể tải nội dung tài liệu. Vui lòng thử lại.';
        setDetailError(msg);
      }
    } finally {
      setIsDetailLoading(false);
    }
  }, []);

  const fetchDocumentsList = useCallback(
    async (preferredDocId?: string | null) => {
      setIsListLoading(true);
      setListError(null);

      try {
        const list = await documentService.getAllDocuments();
        setDocuments(list);

        if (list.length === 0) {
          setSelectedDocId(null);
          setSelectedDoc(null);
          return;
        }

        const targetId =
          preferredDocId && list.some((d) => d.id === preferredDocId)
            ? preferredDocId
            : list[0].id;

        setSelectedDocId(targetId);
        await fetchDocumentDetail(targetId);
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Không thể tải danh sách tài liệu từ máy chủ.';
        setListError(msg);
      } finally {
        setIsListLoading(false);
      }
    },
    [fetchDocumentDetail]
  );

  useEffect(() => {
    fetchDocumentsList();
  }, [fetchDocumentsList]);

  const handleSelectDocument = (docId: string) => {
    setSelectedDocId(docId);
    fetchDocumentDetail(docId);
    if (window.innerWidth < 1024) {
      setIsMobileCatalogOpen(false);
    }
  };

  const handleReloadCurrentDocument = async () => {
    if (!selectedDocId) {
      await fetchDocumentsList();
      return;
    }
    await fetchDocumentDetail(selectedDocId);
  };

  const toggleGroup = (category: DocumentCategory) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [category]: !prev[category],
    }));
  };

  const filteredDocuments = useMemo(() => {
    const cleanQuery = normalizeVietnamese(searchQuery);
    if (!cleanQuery) return documents;

    return documents.filter((doc) => {
      const normalizedName = normalizeVietnamese(doc.name);
      const normalizedFile = normalizeVietnamese(doc.fileName);
      return normalizedName.includes(cleanQuery) || normalizedFile.includes(cleanQuery);
    });
  }, [documents, searchQuery]);

  const groupedDocuments = useMemo(() => {
    const map: Record<DocumentCategory, DocumentSummary[]> = {
      general: [],
      driver: [],
      customer: [],
    };
    for (const doc of filteredDocuments) {
      if (map[doc.category]) {
        map[doc.category].push(doc);
      } else {
        map.general.push(doc);
      }
    }
    return map;
  }, [filteredDocuments]);

  const activeGroupMeta = useMemo(() => {
    const category = selectedDoc?.category;
    return CATEGORY_GROUPS.find((g) => g.key === category) || CATEGORY_GROUPS[0];
  }, [selectedDoc?.category]);

  const hasSearchQuery = searchQuery.trim().length > 0;

  return (
    <section
      id="regulations"
      className="py-8 sm:py-10 bg-[#F4F4F4] min-h-[calc(100vh-72px)]"
    >
      <div className="container">
        {/* Page Heading */}
        <div className="mb-6 sm:mb-8 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-50 border border-red-200 text-[#bc0100] text-xs font-bold uppercase tracking-wider mb-2.5">
              <BookOpen size={14} />
              <span>Trung tâm tài liệu & quy định</span>
            </div>
            <h1
              className="text-[#161D25] font-extrabold uppercase tracking-wide text-xl sm:text-2xl"
              style={{ fontFamily: 'Montserrat' }}
            >
              Quy Định & Hướng Dẫn Sử Dụng
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Tra cứu trực tiếp quy trình vận hành, quy tắc tài xế và chính sách dành cho khách hàng.
            </p>
          </div>

          <button
            type="button"
            onClick={() => fetchDocumentsList(selectedDocId)}
            disabled={isListLoading}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-bold uppercase tracking-wider hover:bg-slate-50 hover:border-slate-400 transition-colors cursor-pointer disabled:opacity-50 self-start sm:self-auto"
          >
            <RefreshCw size={14} className={isListLoading ? 'animate-spin' : ''} />
            <span>Làm mới danh mục</span>
          </button>
        </div>

        {/* Main Content Layout: Sidebar Catalog + Markdown Content */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Search & Category Catalog */}
          <aside className="lg:col-span-4 xl:col-span-3 bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden lg:sticky lg:top-24">
            {/* Mobile Toggle Header */}
            <div className="p-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderOpen size={17} className="text-[#bc0100]" />
                <span className="font-bold text-sm text-[#161D25]">
                  Danh mục tài liệu ({documents.length})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileCatalogOpen(!isMobileCatalogOpen)}
                className="lg:hidden inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-[#bc0100] px-2 py-1 rounded hover:bg-slate-100 cursor-pointer"
              >
                <span>{isMobileCatalogOpen ? 'Thu gọn' : 'Mở rộng'}</span>
                {isMobileCatalogOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
            </div>

            <div className={`${isMobileCatalogOpen ? 'block' : 'hidden lg:block'}`}>
              {/* Search Box */}
              <div className="p-3.5 border-b border-slate-100">
                <div className="relative flex items-center">
                  <Search size={16} className="absolute left-3 text-slate-400 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm theo tên tài liệu..."
                    aria-label="Tìm kiếm tài liệu"
                    className="w-full pl-9 pr-8 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-[#161D25] placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#bc0100] transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Xóa từ khóa tìm kiếm"
                      className="absolute right-2.5 text-slate-400 hover:text-slate-700 p-0.5 rounded-full hover:bg-slate-200/70 cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              </div>

              {/* Catalog Body */}
              <div className="p-3 max-h-[62vh] lg:max-h-[calc(100vh-270px)] overflow-y-auto space-y-2.5">
                {isListLoading ? (
                  <div className="py-10 flex flex-col items-center justify-center text-slate-500 gap-2.5">
                    <Loader2 size={24} className="animate-spin text-[#bc0100]" />
                    <span className="text-xs font-medium">Đang tải danh sách tài liệu...</span>
                  </div>
                ) : listError ? (
                  <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-2.5">
                    <div className="flex items-start gap-2">
                      <AlertCircle size={16} className="shrink-0 mt-0.5 text-rose-600" />
                      <span>{listError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => fetchDocumentsList(selectedDocId)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer"
                    >
                      <RefreshCw size={12} /> Thử lại
                    </button>
                  </div>
                ) : documents.length === 0 ? (
                  <div className="py-10 px-3 text-center text-slate-500 text-xs">
                    Chưa có tài liệu nào trong thư mục Knowledge.
                  </div>
                ) : filteredDocuments.length === 0 ? (
                  <div className="py-8 px-3 text-center space-y-2">
                    <p className="text-xs text-slate-500">
                      Không tìm thấy tài liệu nào phù hợp với từ khóa{' '}
                      <strong className="text-slate-700">"{searchQuery}"</strong>.
                    </p>
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="text-xs font-semibold text-[#bc0100] hover:underline cursor-pointer"
                    >
                      Xóa từ khóa tìm kiếm
                    </button>
                  </div>
                ) : (
                  CATEGORY_GROUPS.map((group) => {
                    const items = groupedDocuments[group.key];
                    if (hasSearchQuery && items.length === 0) {
                      return null;
                    }
                    const isExpanded = hasSearchQuery ? true : expandedGroups[group.key];

                    return (
                      <div
                        key={group.key}
                        className="rounded-lg border border-slate-100 bg-slate-50/50 overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.key)}
                          className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-100/80 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {group.icon}
                            <span className="font-bold text-xs uppercase tracking-wide text-[#161D25] truncate">
                              {group.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600">
                              {items.length}
                            </span>
                            {isExpanded ? (
                              <ChevronDown size={15} className="text-slate-400" />
                            ) : (
                              <ChevronRight size={15} className="text-slate-400" />
                            )}
                          </div>
                        </button>

                        {isExpanded && (
                          <div className="px-2 pb-2 pt-1 space-y-1 bg-white border-t border-slate-100">
                            {items.length === 0 ? (
                              <p className="text-xs text-slate-400 italic px-2 py-2">
                                Chưa có tài liệu trong nhóm này.
                              </p>
                            ) : (
                              items.map((doc) => {
                                const isActive = doc.id === selectedDocId;
                                return (
                                  <button
                                    key={doc.id}
                                    type="button"
                                    onClick={() => handleSelectDocument(doc.id)}
                                    className={`w-full text-left px-2.5 py-2 rounded-md flex items-start gap-2 transition-all cursor-pointer ${
                                      isActive
                                        ? 'bg-red-50 text-[#bc0100] border border-red-200 shadow-2xs'
                                        : 'text-slate-700 hover:bg-slate-50 border border-transparent'
                                    }`}
                                  >
                                    <FileText
                                      size={15}
                                      className={`shrink-0 mt-0.5 ${
                                        isActive ? 'text-[#bc0100]' : 'text-slate-400'
                                      }`}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div
                                        className={`text-xs sm:text-[13px] leading-snug line-clamp-2 ${
                                          isActive ? 'font-bold' : 'font-medium'
                                        }`}
                                      >
                                        {doc.name}
                                      </div>
                                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                                        {doc.fileName}
                                      </div>
                                    </div>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </aside>

          {/* Right Column: Markdown Document Reader */}
          <main className="lg:col-span-8 xl:col-span-9 bg-white rounded-xl border border-slate-200 shadow-xs min-h-[520px] flex flex-col overflow-hidden">
            {isListLoading ? (
              <div className="flex-1 flex flex-col items-center justify-center p-10 text-slate-500 gap-3">
                <Loader2 size={28} className="animate-spin text-[#bc0100]" />
                <p className="text-sm font-medium">Đang tải dữ liệu tài liệu...</p>
              </div>
            ) : documents.length === 0 && !listError ? (
              <div className="flex-1 flex flex-col items-center justify-center p-10 text-center text-slate-500 gap-2">
                <BookOpen size={36} className="text-slate-300" />
                <h2 className="text-base font-bold text-slate-700">Chưa có tài liệu nào</h2>
                <p className="text-sm max-w-md">
                  Thư mục tài liệu hiện chưa có file Markdown (.md) nào để hiển thị.
                </p>
              </div>
            ) : !selectedDocId ? (
              <div className="flex-1 flex flex-col items-center justify-center p-10 text-center text-slate-500 gap-2">
                <FileText size={36} className="text-slate-300" />
                <h2 className="text-base font-bold text-slate-700">Chọn một tài liệu để xem</h2>
                <p className="text-sm max-w-md">
                  Hãy chọn tài liệu từ danh mục bên trái để đọc nội dung chi tiết.
                </p>
              </div>
            ) : (
              <>
                {/* Document Toolbar */}
                <div className="px-5 sm:px-7 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span
                        className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${activeGroupMeta.badgeClass}`}
                      >
                        {activeGroupMeta.icon}
                        <span>{activeGroupMeta.label}</span>
                      </span>
                      {selectedDoc?.fileName && (
                        <span className="text-xs font-mono text-slate-500 bg-white px-2 py-0.5 rounded border border-slate-200 truncate max-w-full">
                          {selectedDoc.fileName}
                        </span>
                      )}
                    </div>
                    <h2 className="text-sm sm:text-base font-bold text-[#161D25] truncate">
                      {selectedDoc?.name ||
                        documents.find((d) => d.id === selectedDocId)?.name ||
                        'Đang tải tài liệu...'}
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={handleReloadCurrentDocument}
                    disabled={isDetailLoading}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-white border border-slate-300 text-slate-700 text-xs font-bold uppercase tracking-wider hover:bg-slate-100 hover:text-[#bc0100] hover:border-[#bc0100]/40 transition-colors cursor-pointer disabled:opacity-50 shrink-0 self-start sm:self-auto"
                    title="Đọc lại nội dung mới nhất từ file Markdown gốc"
                  >
                    <RefreshCw size={14} className={isDetailLoading ? 'animate-spin' : ''} />
                    <span>Tải lại nội dung</span>
                  </button>
                </div>

                {/* Document Body */}
                <div className="p-5 sm:p-8 flex-1 overflow-x-hidden">
                  {isDetailLoading ? (
                    <div className="py-16 flex flex-col items-center justify-center text-slate-500 gap-3">
                      <Loader2 size={28} className="animate-spin text-[#bc0100]" />
                      <p className="text-sm font-medium">Đang đọc nội dung tài liệu mới nhất...</p>
                    </div>
                  ) : detailError ? (
                    <div className="my-6 p-6 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 flex flex-col items-start gap-3">
                      <div className="flex items-center gap-2 font-bold text-sm">
                        <AlertCircle size={18} className="text-rose-600 shrink-0" />
                        <span>
                          {detailNotFound ? 'Không tìm thấy tài liệu' : 'Lỗi tải nội dung tài liệu'}
                        </span>
                      </div>
                      <p className="text-sm text-rose-800">{detailError}</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={handleReloadCurrentDocument}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-rose-600 text-white text-xs font-bold uppercase tracking-wider hover:bg-rose-700 cursor-pointer"
                        >
                          <RefreshCw size={13} /> Thử lại
                        </button>
                        {detailNotFound && (
                          <button
                            type="button"
                            onClick={() => fetchDocumentsList(null)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-white border border-rose-300 text-rose-800 text-xs font-bold uppercase tracking-wider hover:bg-rose-100 cursor-pointer"
                          >
                            Tải lại danh mục
                          </button>
                        )}
                      </div>
                    </div>
                  ) : selectedDoc ? (
                    <MarkdownRenderer content={selectedDoc.content} />
                  ) : null}
                </div>
              </>
            )}
          </main>
        </div>
      </div>
    </section>
  );
};
