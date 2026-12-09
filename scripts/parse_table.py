import csv
import json
import os
import sys


def parse_csv(path: str, max_rows: int = 200):
    encodings = ("utf-8-sig", "utf-8", "cp950", "big5", "latin-1")
    last_err = None
    for enc in encodings:
        try:
            with open(path, "r", encoding=enc, newline="") as f:
                reader = csv.reader(f)
                raw_rows = list(reader)
            break
        except Exception as exc:
            last_err = exc
    else:
        raise RuntimeError(f"無法讀取 CSV 檔案：{last_err}")

    if not raw_rows:
        return {"columns": [], "rows": []}

    headers = [str(c or "").strip() or f"欄位{idx + 1}" for idx, c in enumerate(raw_rows[0])]
    rows = []
    for raw in raw_rows[1 : max_rows + 1]:
        if not any(str(v or "").strip() for v in raw):
            continue
        obj = {}
        for idx, col in enumerate(headers):
            obj[col] = str(raw[idx]).strip() if idx < len(raw) and raw[idx] is not None else ""
        rows.append(obj)
    return {"columns": headers, "rows": rows}


def parse_xlsx(path: str, max_rows: int = 200):
    try:
        import openpyxl  # type: ignore
    except ImportError as exc:
        raise RuntimeError("系統尚未安裝 openpyxl，請改為匯入 CSV 格式或安裝 openpyxl。") from exc

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.active
    raw_rows = []
    for row in ws.iter_rows(values_only=True):
        raw_rows.append(list(row))
        if len(raw_rows) >= max_rows + 1:
            break
    wb.close()

    if not raw_rows:
        return {"columns": [], "rows": []}

    headers = [str(c or "").strip() or f"欄位{idx + 1}" for idx, c in enumerate(raw_rows[0])]
    rows = []
    for raw in raw_rows[1:]:
        if not any(v is not None and str(v).strip() for v in raw):
            continue
        obj = {}
        for idx, col in enumerate(headers):
            val = raw[idx] if idx < len(raw) else ""
            obj[col] = "" if val is None else str(val).strip()
        rows.append(obj)
    return {"columns": headers, "rows": rows}


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "請提供檔案路徑"}, ensure_ascii=False))
        sys.exit(1)

    target = sys.argv[1]
    ext = os.path.splitext(target)[1].lower()
    if ext == ".csv":
        result = parse_csv(target)
    elif ext in (".xlsx", ".xlsm"):
        result = parse_xlsx(target)
    else:
        print(json.dumps({"error": f"不支援的表格格式：{ext}，請使用 .xlsx 或 .csv"}, ensure_ascii=False))
        sys.exit(1)

    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    main()
