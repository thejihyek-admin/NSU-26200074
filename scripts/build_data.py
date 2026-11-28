"""나라장터 발주계획 xlsx → 웹앱용 data/orders.js 변환.

사용법 (저장소 루트에서):
    uv run --no-project --with openpyxl python scripts/build_data.py

반복이 많은 열은 사전(dictionary) + 인덱스 배열로, 고유값이 많은 열은 문자열 배열로 저장해
파일 크기를 줄인다. 결과는 `window.ORDERS = {...}` 형태라 index.html을 더블클릭해도(file://) 동작한다.
"""
import json
import pathlib
import sys

from openpyxl import load_workbook

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "UI-ADOCAA-003R.나라장터 발주 계획 내역.xlsx"
OUT = ROOT / "data" / "orders.js"

# (원본 열 이름, 출력 키, 저장 방식)
COLUMNS = [
    ("조달방식", "method", "dict"),
    ("발주계획번호", "no", "raw"),
    ("사업명", "name", "dict"),
    ("발주시기", "month", "dict"),
    ("발주기관", "org", "dict"),
    ("계약방법", "contract", "dict"),
    ("국제입찰대상여부", "intl", "dict"),
    ("협정구분", "agree", "dict"),
    ("신규장기구분", "term", "dict"),
    ("발주기관담당부서", "dept", "dict"),
    ("발주기관소재시군구", "region", "dict"),
    ("품명", "item", "dict"),
    ("세부품명", "subitem", "dict"),
    ("용도", "usage", "dict"),
    ("주요규격", "spec", "dict"),
    ("물품수량", "qty", "dict"),
    ("단위", "unit", "dict"),
    ("구매예정금액(예산액)", "amount", "num"),
]


def main() -> None:
    src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else SRC
    wb = load_workbook(src, read_only=True, data_only=True)
    rows = wb.worksheets[0].iter_rows(values_only=True)
    header = list(next(rows))
    idx = {name: header.index(name) for name, _, _ in COLUMNS}

    dicts = {key: {"": 0} for _, key, kind in COLUMNS if kind == "dict"}
    cols = {key: [] for _, key, _ in COLUMNS}
    for r in rows:
        for name, key, kind in COLUMNS:
            v = r[idx[name]]
            if kind == "num":
                cols[key].append(round(float(v)) if v is not None else 0)
                continue
            s = "" if v is None else str(v).strip()
            if kind == "raw":
                cols[key].append(s)
            else:
                d = dicts[key]
                if s not in d:
                    d[s] = len(d)
                cols[key].append(d[s])

    payload = {
        "source": src.name,
        "count": len(cols["no"]),
        "dict": {k: list(d.keys()) for k, d in dicts.items()},
        "cols": cols,
    }
    OUT.parent.mkdir(exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    OUT.write_text("window.ORDERS=" + text + ";\n", encoding="utf-8")
    print(f"{payload['count']} rows → {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
