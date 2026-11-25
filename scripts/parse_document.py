import json
import os
import sys

def parse_pdf(path: str):
    import pdfplumber
    pages_text = []
    with pdfplumber.open(path) as pdf:
        for idx, page in enumerate(pdf.pages, start=1):
            parts = []
            txt = (page.extract_text() or "").strip()
            if txt:
                parts.append(txt)
            try:
                tables = page.extract_tables() or []
                for tbl in tables:
                    rows = []
                    for row in tbl:
                        cleaned = [str(c or "").strip().replace("\n", " ") for c in row]
                        if any(cleaned):
                            rows.append(" | ".join(cleaned))
                    if rows:
                        tbl_block = "\n".join(rows)
                        if tbl_block not in txt:
                            parts.append(tbl_block)
            except Exception:
                pass
            if parts:
                pages_text.append(f"[第 {idx} 頁]\n" + "\n".join(parts))
        return "\n\n".join(pages_text), len(pdf.pages)

def parse_docx(path: str):
    import docx
    doc = docx.Document(path)
    blocks = []
    for p in doc.paragraphs:
        t = p.text.strip()
        if t:
            blocks.append(t)
    for tbl in doc.tables:
        rows = []
        for row in tbl.rows:
            cells = [c.text.strip().replace("\n", " ") for c in row.cells]
            if any(cells):
                rows.append(" | ".join(cells))
        if rows:
            blocks.append("\n".join(rows))
    return "\n\n".join(blocks), 1

def parse_xlsx(path: str):
    import openpyxl
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    sheets = []
    for name in wb.sheetnames:
        ws = wb[name]
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = [str(v).strip().replace("\n", " ") if v is not None else "" for v in row]
            if any(cells):
                rows.append(" | ".join(cells))
        if rows:
            sheets.append(f"[工作表：{name}]\n" + "\n".join(rows))
    wb.close()
    return "\n\n".join(sheets), len(wb.sheetnames)

def parse_text(path: str):
    for enc in ("utf-8-sig", "utf-8", "cp950", "big5"):
        try:
            with open(path, "r", encoding=enc) as f:
                return f.read().strip(), 1
        except Exception:
            continue
    with open(path, "r", encoding="utf-8", errors="ignore") as f:
        return f.read().strip(), 1

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "缺少檔案路徑"}, ensure_ascii=False))
        sys.exit(1)
    file_path = sys.argv[1]
    ext = (sys.argv[2] if len(sys.argv) >= 3 else os.path.splitext(file_path)[1]).lower()
    if not ext.startswith("."):
        ext = "." + ext
    try:
        if ext == ".pdf":
            text, pages = parse_pdf(file_path)
        elif ext == ".docx":
            text, pages = parse_docx(file_path)
        elif ext in (".xlsx", ".xlsm"):
            text, pages = parse_xlsx(file_path)
        elif ext in (".txt", ".md", ".csv", ".json"):
            text, pages = parse_text(file_path)
        else:
            print(json.dumps({"ok": False, "error": f"不支援的檔案格式：{ext}"}, ensure_ascii=False))
            sys.exit(1)

        text = (text or "").strip()
        if not text:
            print(json.dumps({"ok": False, "error": "檔案解析後無可擷取文字（若為掃描影像 PDF 請先執行 OCR）"}, ensure_ascii=False))
            sys.exit(1)

        print(json.dumps({
            "ok": True,
            "text": text,
            "pages": pages,
            "char_count": len(text)
        }, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"檔案解析失敗：{str(e)}"}, ensure_ascii=False))
        sys.exit(1)

if __name__ == "__main__":
    main()
