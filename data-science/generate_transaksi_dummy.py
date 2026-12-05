#!/usr/bin/env python3
"""
Generator data transaksi DUMMY untuk Toko Indo Telur (Capstone Asah 2026, Tim A26-CS201).

Menghasilkan 4 tabel CSV yang kolomnya mengikuti database-schema.md:
    products_transactions_dummy.csv, customers_dummy.csv,
    transactions_dummy.csv, transaction_items_dummy.csv

SELURUH DATA INI DUMMY. Bukan data penjualan nyata Toko Indo Telur.
- Pelanggan fiktif (nama, pemilik, telepon, alamat karangan).
- Harga jual = harga acuan x (1 + margin acak). Margin adalah ASUMSI tim.
- Pola popularitas produk, jumlah per nota, dan status adalah hasil rancangan
  (lihat bagian PARAMETER), bukan temuan tentang toko.

Cara menjalankan (Python 3, tanpa library tambahan):
    python data-science/generate_transaksi_dummy.py
    python data-science/generate_transaksi_dummy.py folder/keluaran

Dengan SEED yang sama, hasil selalu identik.
"""
import csv
import hashlib
import json
import random
import re
import sys
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

# ----------------------------------------------------------------------------
# PARAMETER (asumsi pembuatan data; ubah di sini, catat di data card)
# ----------------------------------------------------------------------------
SEED = 42
N_TRANSACTIONS = 150
N_CUSTOMERS = 12
START_DATE = datetime(2026, 11, 19)          # tanggal transaksi pertama
END_DATE = datetime(2026, 12, 3)             # tanggal transaksi terakhir
HOUR_RANGE = (7, 16)                         # jam transaksi (WITA)
ITEMS_PER_NOTA = list(range(1, 9))           # 1 sampai 8 item
ITEMS_PER_NOTA_WEIGHTS = [20, 22, 18, 14, 10, 8, 5, 3]
MARGIN_RANGE = (0.05, 0.15)                  # margin harga jual atas harga acuan
N_PRICE_CHANGES = 2                          # jumlah produk yang harganya berubah
PRICE_CHANGE_DATE = datetime(2026, 11, 26, 8, 0)
PRICE_CHANGE_FACTOR = Decimal("1.04")
FULFILLMENT = ["delivered", "ready", "draft"]
FULFILLMENT_WEIGHTS = [85, 10, 5]
# Pembayaran hanya untuk nota 'delivered' (mengikuti aturan alur pembayaran FS)
PAYMENT_DELIVERED = ["paid", "unpaid", "partial"]
PAYMENT_DELIVERED_WEIGHTS = [65, 30, 5]
PAYMENT_METHODS = ["cash", "transfer"]
PAYMENT_METHOD_WEIGHTS = [60, 40]
PAID_AT_MAX_DELAY_HOURS = 36
PAID_AT_CAP = datetime(2026, 12, 5, 8, 0)    # paid_at tidak melewati tanggal ini
POPULARITY_SIGMA = 0.8                       # sebaran popularitas (lognormal)
STAPLE_CATEGORIES = {"Beras", "Gula", "Minyak", "Mi instan", "Telur"}
STAPLE_BOOST = 1.5

WITA = timezone(timedelta(hours=8))
ALLOWED_CATEGORIES = {"Telur", "Beras", "Minyak", "Gula", "Tepung", "Mi instan", "Kopi", "Lainnya"}

# Jumlah per nota menurut satuan jual (rentang bilangan bulat, ASUMSI tim)
QTY_RANGE = {"karung": (1, 5), "dus": (1, 10), "pak": (3, 20), "ball": (1, 3), "rak": (2, 10)}

# ----------------------------------------------------------------------------
# KATALOG: (nama, kategori, satuan, harga_acuan, harga_tetap)
# harga_acuan: harga dari contoh nota PEMBELIAN toko, dipakai hanya sebagai acuan
#   skala harga. Harga jual dummy diturunkan dari sini + margin asumsi.
# harga_tetap: dipakai langsung sebagai harga jual (tanpa margin).
# ----------------------------------------------------------------------------
CATALOG = [
    ("Gula KTM 25 kg", "Gula", "karung", 935000, None),
    ("Gula RMI", "Gula", "karung", 925000, None),
    ("Beras Ayam Jantan 25 kg", "Beras", "karung", 418000, None),
    ("Beras Ayam Jantan 10 kg", "Beras", "karung", 172000, None),
    ("Beras Berlian 25 kg", "Beras", "karung", 425000, None),
    ("Beras Berlian 10 kg", "Beras", "karung", 177000, None),
    ("Ketan Cap Udang", "Beras", "karung", 580000, None),
    ("Indomie Kari Ayam", "Mi instan", "dus", 120000, None),
    ("Indomie Rendang", "Mi instan", "dus", 120000, None),
    ("Indomie Seblak", "Mi instan", "dus", 116000, None),
    ("Indomie Soto Lamongan", "Mi instan", "dus", 117000, None),
    ("Indomie Cabe Ijo", "Mi instan", "dus", 120000, None),
    ("Minyak Goreng Sunco 2 Liter", "Minyak", "dus", 288000, None),
    ("Tepung Beras", "Tepung", "dus", 198000, None),
    ("Tepung Tapioka P.Tani", "Tepung", "dus", 268000, None),
    ("Tepung Ketan Rose Brand", "Tepung", "dus", 418000, None),
    ("Kanji Rose Brand (dus)", "Tepung", "dus", 215000, None),
    ("Kanji Rose Brand (karung)", "Tepung", "karung", 235000, None),
    ("Coffeemix", "Kopi", "dus", 855000, None),
    ("Creamylatte", "Kopi", "dus", 199000, None),
    ("Bubuk Vanili Bulat", "Lainnya", "pak", 48000, None),
    ("Asam Jawa Cap Kepala Udang", "Lainnya", "pak", 39000, None),
    ("Nissin Crispy Crackers", "Lainnya", "dus", 318000, None),
    ("Nipis Madu 330 ml", "Lainnya", "dus", 53000, None),
    ("Teh Pucuk", "Lainnya", "dus", 75500, None),
    ("Orange Water", "Lainnya", "dus", 168000, None),
    ("Sohun Srimpi", "Lainnya", "karung", 560000, None),
    ("Naraya Soya", "Lainnya", "dus", 135000, None),
    ("Haan", "Lainnya", "dus", 172000, None),
    ("Collagena", "Lainnya", "dus", 123000, None),
    ("Apollo Pandan", "Lainnya", "dus", 570000, None),
    ("Apollo Cokelat", "Lainnya", "dus", 570000, None),
    ("Apollo Blueberry", "Lainnya", "dus", 570000, None),
    ("Krupuk Unyil", "Lainnya", "ball", 160000, None),
    ("Kenji", "Lainnya", "dus", 66000, None),
    ("Sirup DHT", "Lainnya", "dus", 325000, None),
    ("Le Minerale 1500 ml", "Lainnya", "dus", 60000, None),
    ("Le Minerale Mini", "Lainnya", "dus", 47500, None),
    ("Roma Kelapa", "Lainnya", "dus", 242000, None),
    ("Teh Tarik", "Lainnya", "dus", 363000, None),
    ("Energen Kacang Hijau", "Lainnya", "dus", 322000, None),
    ("Energen Cokelat", "Lainnya", "dus", 322000, None),
    ("Kacang Hijau Kupas", "Lainnya", "karung", 665000, None),
    ("Buavita Jambu", "Lainnya", "dus", 188000, None),
    # Telur tidak ada di contoh nota; harga mengikuti contoh di README DS
    # (Telur ayam 1 rak, 55000). Harga jual langsung, tanpa margin.
    ("Telur Ayam 1 Rak", "Telur", "rak", None, 55000),
]

CUSTOMER_AREAS = ["A", "B", "C", "D"]


# ----------------------------------------------------------------------------
# Fungsi bantu
# ----------------------------------------------------------------------------
def round500(x):
    return int((Decimal(x) / 500).to_integral_value(ROUND_HALF_UP)) * 500


def d2(x):
    return Decimal(x).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def ts(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S") + "+08"


def fmt2(x):
    return f"{d2(x):.2f}"


def fmt3(x):
    return f"{Decimal(x).quantize(Decimal('0.001')):.3f}"


def slug_sku(name, idx):
    base = re.sub(r"[^A-Z0-9]+", "-", name.upper()).strip("-")[:50]
    return f"{base}-{idx:02d}"


def write_csv(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()[:16]


# ----------------------------------------------------------------------------
# Pembuatan data
# ----------------------------------------------------------------------------
def build(rng):
    # --- products ---
    products = []
    for i, (name, cat, unit, acuan, fixed) in enumerate(CATALOG, start=1):
        if fixed is not None:
            price = Decimal(fixed)
        else:
            margin = Decimal(str(round(rng.uniform(*MARGIN_RANGE), 4)))
            price = Decimal(round500(Decimal(acuan) * (1 + margin)))
        products.append({
            "id": i, "sku": slug_sku(name, i), "name": name, "category": cat,
            "unit": unit, "price_old": price, "price_new": price, "change_dt": None,
        })

    eligible = [p for p in products if CATALOG[p["id"] - 1][4] is None]
    change_dt = PRICE_CHANGE_DATE.replace(tzinfo=WITA)
    for p in rng.sample(eligible, N_PRICE_CHANGES):
        new = Decimal(round500(p["price_old"] * PRICE_CHANGE_FACTOR))
        if new == p["price_old"]:
            new += 500
        p["price_new"], p["change_dt"] = new, change_dt

    def price_at(p, dt):
        if p["change_dt"] is not None and dt >= p["change_dt"]:
            return p["price_new"]
        return p["price_old"]

    weights = []
    for p in products:
        w = rng.lognormvariate(0, POPULARITY_SIGMA)
        if p["category"] in STAPLE_CATEGORIES:
            w *= STAPLE_BOOST
        weights.append(w)

    # --- customers (fiktif) ---
    customers = []
    for i in range(1, N_CUSTOMERS + 1):
        customers.append({
            "id": i,
            "name": f"Toko Dummy {i:02d}",
            "owner": f"Pemilik Dummy {i:02d}",
            "phone": f"0800-0000-{i:04d}",
            "address": f"Area Dummy {CUSTOMER_AREAS[(i - 1) % len(CUSTOMER_AREAS)]}",
        })
    cust_weights = [rng.lognormvariate(0, 0.7) for _ in customers]

    # --- tanggal transaksi (diurutkan agar nomor nota naik seiring waktu) ---
    n_days = (END_DATE - START_DATE).days + 1
    dts = []
    for _ in range(N_TRANSACTIONS):
        dt = START_DATE + timedelta(
            days=rng.randint(0, n_days - 1), hours=rng.randint(*HOUR_RANGE),
            minutes=rng.randint(0, 59), seconds=rng.randint(0, 59))
        dts.append(dt.replace(tzinfo=WITA))
    dts.sort()

    cap = PAID_AT_CAP.replace(tzinfo=WITA)
    transactions, items = [], []
    item_id = 0
    for tid, dt in enumerate(dts, start=1):
        cust = rng.choices(customers, weights=cust_weights)[0]
        status = rng.choices(FULFILLMENT, weights=FULFILLMENT_WEIGHTS)[0]
        if status == "delivered":
            pay = rng.choices(PAYMENT_DELIVERED, weights=PAYMENT_DELIVERED_WEIGHTS)[0]
        else:
            pay = "unpaid"
        method = paid_at = None
        if pay in ("paid", "partial"):
            method = rng.choices(PAYMENT_METHODS, weights=PAYMENT_METHOD_WEIGHTS)[0]
        if pay == "paid":
            paid_at = min(dt + timedelta(minutes=rng.randint(5, PAID_AT_MAX_DELAY_HOURS * 60)), cap)
        # 'partial' historis: paid_at kosong (sah menurut skema)

        k = rng.choices(ITEMS_PER_NOTA, weights=ITEMS_PER_NOTA_WEIGHTS)[0]
        pool, w = list(range(len(products))), weights[:]
        chosen = []
        for _ in range(k):
            j = rng.choices(range(len(pool)), weights=w)[0]
            chosen.append(pool.pop(j))
            w.pop(j)

        total = Decimal("0.00")
        for pi in chosen:
            p = products[pi]
            lo, hi = QTY_RANGE[p["unit"]]
            qty = Decimal(rng.randint(lo, hi))
            unit_price = d2(price_at(p, dt))
            subtotal = d2(qty * unit_price)
            total += subtotal
            item_id += 1
            items.append({
                "id": item_id, "transaction_id": tid, "product_id": p["id"],
                "name": p["name"], "unit": p["unit"], "qty": qty,
                "unit_price": unit_price, "subtotal": subtotal,
            })

        transactions.append({
            "id": tid,
            "client_id": str(uuid.UUID(int=rng.getrandbits(128), version=4)),
            "invoice": f"NT-{tid:012d}",
            "dt": dt, "total": d2(total), "method": method, "pay": pay,
            "created_at": dt + timedelta(seconds=rng.randint(1, 5)),
            "customer": cust, "fulfillment": status, "paid_at": paid_at,
        })
    return products, customers, transactions, items, price_at


# ----------------------------------------------------------------------------
# Pengecekan aturan skema
# ----------------------------------------------------------------------------
def validate(products, customers, transactions, items):
    pid = {p["id"] for p in products}
    cid = {c["id"] for c in customers}
    tid = {t["id"] for t in transactions}
    assert len({p["sku"] for p in products}) == len(products), "SKU tidak unik"
    assert len({t["invoice"] for t in transactions}) == len(transactions), "Nomor nota tidak unik"
    assert len({t["client_id"] for t in transactions}) == len(transactions), "UUID tidak unik"
    assert all(p["category"] in ALLOWED_CATEGORIES for p in products), "Kategori tidak sah"
    assert all(p["price_old"] >= 0 and p["price_new"] >= 0 for p in products), "Harga negatif"
    assert all(t["customer"]["id"] in cid for t in transactions), "customer_id tidak ada"

    sums = {}
    for it in items:
        assert it["transaction_id"] in tid, "transaction_id tidak ada"
        assert it["product_id"] in pid, "product_id tidak ada"
        assert it["qty"] > 0, "quantity harus > 0"
        assert it["unit_price"] >= 0, "unit_price negatif"
        assert it["subtotal"] == d2(it["qty"] * it["unit_price"]), "subtotal salah"
        sums[it["transaction_id"]] = sums.get(it["transaction_id"], Decimal("0")) + it["subtotal"]

    seen_products = {}
    for it in items:
        seen_products.setdefault(it["transaction_id"], []).append(it["product_id"])
    for t in transactions:
        assert t["id"] in sums, "nota tanpa item"
        assert t["total"] == d2(sums[t["id"]]), "total_amount != jumlah subtotal"
        assert len(set(seen_products[t["id"]])) == len(seen_products[t["id"]]), "produk dobel dalam satu nota"
        assert t["fulfillment"] in ("draft", "ready", "delivered")
        assert t["pay"] in ("unpaid", "paid", "partial")
        if t["pay"] == "unpaid":
            assert t["method"] is None and t["paid_at"] is None, "unpaid harus tanpa metode dan paid_at"
        else:
            assert t["method"] in ("cash", "transfer"), "paid/partial wajib punya metode"
            assert t["fulfillment"] == "delivered", "pembayaran hanya untuk nota delivered"
        if t["paid_at"] is not None:
            assert t["paid_at"] >= t["dt"], "paid_at sebelum tanggal nota"
    assert {t["fulfillment"] for t in transactions} == {"draft", "ready", "delivered"}, "status kurang bervariasi"


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "data"
    out.mkdir(parents=True, exist_ok=True)
    rng = random.Random(SEED)
    products, customers, transactions, items, price_at = build(rng)
    validate(products, customers, transactions, items)

    created = datetime(2026, 11, 19, 8, 0, tzinfo=WITA)
    # Produk baru wajib berstok 0 (stok hanya berubah lewat stock_movements)
    p_rows = [[p["id"], p["sku"], p["name"], "Data dummy", p["category"],
               fmt2(p["price_new"]), fmt3(0), p["unit"], "true",
               ts(created), ts(p["change_dt"] or created)] for p in products]
    c_rows = [[c["id"], c["name"], c["owner"], c["phone"], c["address"]] for c in customers]
    t_rows = []
    for t in transactions:
        c = t["customer"]
        snap = json.dumps({"name": c["name"], "owner": c["owner"],
                           "phone": c["phone"], "address": c["address"]}, ensure_ascii=False)
        t_rows.append([t["id"], t["client_id"], t["invoice"], ts(t["dt"]), fmt2(t["total"]),
                       t["method"] or "", t["pay"], "", ts(t["created_at"]), c["id"], snap,
                       t["fulfillment"], ts(t["paid_at"]) if t["paid_at"] else ""])
    i_rows = [[i["id"], i["transaction_id"], i["product_id"], i["name"], i["unit"],
               fmt3(i["qty"]), fmt2(i["unit_price"]), fmt2(i["subtotal"])] for i in items]

    files = {
        "products_dummy.csv": (["id", "sku", "name", "description", "category", "price", "stock",
                                "unit", "is_active", "created_at", "updated_at"], p_rows),
        "customers_dummy.csv": (["id", "name", "owner", "phone", "address"], c_rows),
        "transactions_dummy.csv": (["id", "client_transaction_id", "invoice_number", "transaction_date",
                                    "total_amount", "payment_method", "payment_status", "notes",
                                    "created_at", "customer_id", "customer_snapshot",
                                    "fulfillment_status", "paid_at"], t_rows),
        "transaction_items_dummy.csv": (["id", "transaction_id", "product_id", "product_name_snapshot",
                                         "unit_snapshot", "quantity", "unit_price", "subtotal"], i_rows),
    }
    for name, (header, rows) in files.items():
        write_csv(out / name, header, rows)

    print(f"Seed={SEED} | keluaran: {out}")
    for name, (_, rows) in files.items():
        print(f"  {name:<30} {len(rows):>4} baris  sha256={sha256(out / name)}")
    from collections import Counter
    print("  status pemenuhan:", dict(Counter(t["fulfillment"] for t in transactions)))
    print("  status bayar    :", dict(Counter(t["pay"] for t in transactions)))
    print("  item per nota   : rata-rata %.2f" % (len(items) / len(transactions)))
    print("  Semua pengecekan skema LOLOS. Seluruh data DUMMY.")


if __name__ == "__main__":
    main()
