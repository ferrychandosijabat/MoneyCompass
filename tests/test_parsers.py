"""Unit tests for Rupiah/date regexes, offline receipt OCR (<3s), and PDF bank parsers."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from app.core.deduplicator import STATUS_POTENTIAL_DUP, annotate_staging_rows
from app.database import init_db, insert_transactions
from app.parsers import bca_statement_parser, seabank_statement_parser
from app.parsers.ocr_engine import parse_receipt_image, warmup_ocr
from app.parsers.pdf_parser import parse_pdf_statement
from app.parsers.receipt_regex import extract_datetime_id, extract_receipt_fields, parse_rupiah_amount


def test_parse_rupiah_amount_variants() -> None:
    assert parse_rupiah_amount("Rp 50.000") == 50000.0
    assert parse_rupiah_amount("IDR 50,000.00") == 50000.0
    assert parse_rupiah_amount("Rp 1.400.000,00") == 1400000.0
    assert parse_rupiah_amount("Rp189.200,-") == 189200.0
    assert parse_rupiah_amount("379.00") == 379.0


def test_extract_datetime_id_formats() -> None:
    assert extract_datetime_id("18 Des 2026 20:05 WIB") == "2026-12-18 20:05:00"
    assert extract_datetime_id("18/12/2026 20:05") == "2026-12-18 20:05:00"
    assert extract_datetime_id("18 Desember 2026, 08:15") == "2026-12-18 08:15:00"


def test_offline_receipt_ocr_under_3_seconds_and_dup_warning(tmp_path: Path) -> None:
    db_path = tmp_path / "ocr_test.db"
    init_db(db_path)

    # Insert an existing SeaBank Rp 22.000 transaction on the same day to verify duplicate flagging
    insert_transactions(
        [
            {
                "timestamp": "2026-12-18 14:00:00",
                "type": "Expense",
                "category": "Makan",
                "amount": -22000.0,
                "currency": "IDR",
                "memo": "Tianlala Outlet",
                "wallet_raw": "SeaBank",
            }
        ],
        source_file="seed",
        db_path=db_path,
    )

    # Create high-contrast synthetic Indonesian QRIS receipt PNG
    img = Image.new("RGB", (900, 620), color="white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", 32)
    except OSError:
        font = ImageFont.load_default()

    lines = [
        "TRANSAKSI BERHASIL",
        "SeaBank",
        "18 Des 2026 20:05",
        "Merchant: Tianlala Da Hong Pao",
        "Biaya Admin: Rp 0",
        "Total Bayar: Rp 22.000",
    ]
    y = 40
    for ln in lines:
        draw.text((50, y), ln, fill="black", font=font)
        y += 75

    buf = BytesIO()
    img.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    warmup_ocr()
    rows, info = parse_receipt_image(
        png_bytes, source_name="struk_qris.png", default_wallet="BCA", db_path=db_path
    )

    assert info["elapsed_ms"] < 3000.0
    assert len(rows) == 1
    row = rows[0]
    assert row["amount"] == -22000.0
    assert row["wallet_raw"] == "SeaBank"
    assert row["category"] == "Makan"
    assert row["timestamp"].startswith("2026-12-18 20:05")

    annotated = annotate_staging_rows(rows, db_path=db_path)
    assert annotated[0]["dup_status"] == STATUS_POTENTIAL_DUP


def test_bca_and_seabank_statement_parsers() -> None:
    bca_text = """
    PT BANK CENTRAL ASIA TBK
    MUTASI REKENING
    PERIODE : DESEMBER 2026
    01/12 SALDO AWAL 5.000.000,00
    02/12 QRIS TIANLALA 22.000,00 DB 4.978.000,00
    05/12 TRANSFER MASUK ULOS 580.000,00 CR 5.558.000,00
    """
    assert bca_statement_parser.can_parse(bca_text)
    bca_rows = bca_statement_parser.parse_statement(bca_text)
    assert len(bca_rows) == 2
    assert bca_rows[0]["type"] == "Expense" and bca_rows[0]["amount"] == -22000.0
    assert bca_rows[1]["type"] == "Income" and bca_rows[1]["amount"] == 580000.0

    sb_text = """
    SeaBank Indonesia
    18 Des 2026 00:00 Bunga Tabungan +379.00
    18 Des 2026 20:05 Bayar QRIS Pangsit -189.200
    """
    assert seabank_statement_parser.can_parse(sb_text)
    sb_rows = seabank_statement_parser.parse_statement(sb_text)
    assert len(sb_rows) == 2
    assert sb_rows[0]["type"] == "Income" and sb_rows[0]["amount"] == 379.0
    assert sb_rows[1]["type"] == "Expense" and sb_rows[1]["amount"] == -189200.0


def test_scanned_pdf_ocr_fallback(tmp_path: Path) -> None:
    db_path = tmp_path / "pdf_test.db"
    init_db(db_path)

    # Render an image-only PDF (zero embedded text) to test pdfplumber -> OCR fallback
    img = Image.new("RGB", (900, 620), color="white")
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("arial.ttf", 32)
    except OSError:
        font = ImageFont.load_default()

    y = 40
    for ln in [
        "TRANSAKSI BERHASIL",
        "myBCA",
        "16 Des 2026 09:35",
        "Merchant: Grab Car Rawa Buaya",
        "Total Bayar: Rp 15.000",
    ]:
        draw.text((50, y), ln, fill="black", font=font)
        y += 80

    pdf_path = tmp_path / "scanned_receipt.pdf"
    img.save(pdf_path, "PDF", resolution=150.0)

    warmup_ocr()
    rows, meta = parse_pdf_statement(pdf_path, source_name="scanned_receipt.pdf", db_path=db_path)
    assert meta["used_ocr_fallback"] is True
    assert len(rows) == 1
    assert rows[0]["amount"] == -15000.0
    assert rows[0]["wallet_raw"] == "BCA"
    assert rows[0]["category"] == "Transportasi"


def test_real_receipt_layouts_astro_alfamart_grabfood() -> None:
    # 1. Astro e-commerce receipt
    astro_lines = [
        "Pesanan",
        "BCAVirtualAccount",
        "MetodePembayaran",
        "INV/AS/20260906/591/2852850/56193861",
        "Pengiriman",
        "45menit-1jam",
        "1x",
        "Rp78.300",
        "SetraRamosBerasPremiumAstroGoods5kg",
        "(Rp80.800)",
        "Rp23.200",
        "REFILLAQUAMineralWaterGalon19liter",
        "Rp110.800Rp108.300",
        "Total Harga Barang",
        "Rp3.000",
        "Total Biaya Layanan",
        "Rp15.000 Rp5.000",
        "Total Ongkir",
        "-Rp5.000",
        "GRATISONGKIR",
        "Total",
        "Rp111.300",
    ]
    astro = extract_receipt_fields(astro_lines, default_wallet="GoPay")
    assert astro["amount"] == -111300.0
    assert astro["wallet_raw"] == "BCA"
    assert astro["timestamp"] == "2026-09-06 00:00:00"
    assert "SetraRamos" in astro["memo"]

    # 2. Alfamart / Alfagift digital receipt
    alfa_lines = [
        "Alfamart",
        "ALFAMARTRAYAKEMBANGAN/081294655460",
        "TotalItem",
        "59,300",
        "5",
        "4,200",
        "Total Disc.",
        "TotalBelanja",
        "55,100",
        "QRISCPMBCA",
        "Kembalian",
        "0",
        "Tgl.05-12-202617:57:06V.2026.9.2",
        "1949poinAndaakanexpiredpada",
        "31-Dec-2026",
        "VoucherRp50.000",
        "belanja minRp750.000",
    ]
    alfa = extract_receipt_fields(alfa_lines, default_wallet="GoPay")
    assert alfa["amount"] == -55100.0
    assert alfa["wallet_raw"] == "BCA"
    assert alfa["timestamp"] == "2026-12-05 17:57:06"
    assert alfa["memo"] == "Alfamart"

    # 3. GrabFood Order Summary (2-column OCR where amount precedes label)
    grab_lines = [
        "5:18M-",
        "13Dec2026,11:25AM",
        "35.9C",
        "OrderSummary",
        "BangorSultan",
        "56.500",
        "1x",
        "BangorSausage",
        "30.500",
        "1x",
        "Subtotal",
        "Rp106.500",
        "Incl.Tax",
        "9.682",
        "Delivery fee",
        "11.000",
        "Platformfee",
        "4.000",
        "-10.000",
        "Rp10.000 off delivery",
        "-50.000",
        "50%off(uptoRp50.000)",
        "Rp68.000",
        "Total (incl.tax)",
        "Contact Grab",
    ]
    grab = extract_receipt_fields(grab_lines, default_wallet="GoPay")
    assert grab["amount"] == -68000.0
    assert grab["timestamp"] == "2026-12-13 11:25:00"
    assert "BangorSultan" in grab["memo"]


def test_ingest_ocr_text_endpoint(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from app.api.main import app

    db_path = tmp_path / "ocr_text_api.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    init_db(db_path)

    raw_text = "\n".join(
        [
            "Alfamart",
            "TotalItem",
            "59,300",
            "TotalBelanja",
            "55,100",
            "QRISCPMBCA",
            "Tgl.05-12-202617:57:06V.2026.9.2",
        ]
    )
    with TestClient(app) as client:
        res = client.post(
            "/api/ingest/ocr-text",
            json={
                "raw_text": raw_text,
                "filename": "alfagift.jpg",
                "default_wallet": "GoPay",
                "elapsed_ms": 420,
            },
        )
    assert res.status_code == 200
    data = res.json()
    assert len(data["items"]) == 1
    item = data["items"][0]
    assert item["amount"] == -55100.0
    assert item["wallet_raw"] == "BCA"
    assert item["category"] == "Belanja"
    assert item["memo"] == "Alfamart"
    assert item["date_display"] == "12/05/2026, 5:57 PM"


def test_transaction_receipt_attachment_lifecycle_and_csv_contract(
    tmp_path: Path, monkeypatch
) -> None:
    from fastapi.testclient import TestClient

    from app.api.main import app

    db_path = tmp_path / "tx_attach_api.db"
    monkeypatch.setenv("LOKAFIN_DB_PATH", str(db_path))
    init_db(db_path)

    sample_url_1 = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/"
    sample_url_2 = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/"

    with TestClient(app) as client:
        create_res = client.post(
            "/api/transactions",
            json={
                "timestamp": "12/05/2026, 5:57 PM",
                "type": "Expense",
                "category": "Belanja",
                "amount": 55100,
                "currency": "IDR",
                "memo": "Alfamart",
                "wallet_raw": "BCA",
                "receipt_data_url": sample_url_1,
                "receipt_filename": "struk_alfamart.jpg",
                "receipt_mime_type": "image/jpeg",
            },
        )
        assert create_res.status_code == 200
        assert create_res.json()["inserted"] == 1

        # List endpoint must flag has_receipt without embedding base64 data_url
        list_res = client.get("/api/transactions")
        assert list_res.status_code == 200
        tx = list_res.json()["items"][0]
        tx_id = tx["id"]
        assert tx["has_receipt"] is True
        assert "receipt_data_url" not in tx

        # Dedicated attachment endpoint returns full data URL
        att_res = client.get(f"/api/transactions/{tx_id}/attachment")
        assert att_res.status_code == 200
        att_body = att_res.json()
        assert att_body["has_receipt"] is True
        assert att_body["attachment"]["data_url"] == sample_url_1
        assert att_body["attachment"]["filename"] == "struk_alfamart.jpg"

        # Replace attachment via PUT
        upd_res = client.put(
            f"/api/transactions/{tx_id}",
            json={
                "receipt_data_url": sample_url_2,
                "receipt_filename": "struk_baru.jpg",
                "receipt_mime_type": "image/jpeg",
            },
        )
        assert upd_res.status_code == 200
        att_res2 = client.get(f"/api/transactions/{tx_id}/attachment")
        assert att_res2.json()["attachment"]["data_url"] == sample_url_2
        assert att_res2.json()["attachment"]["filename"] == "struk_baru.jpg"

        # CSV export contract remains strictly 7 columns
        import csv
        from io import StringIO

        csv_res = client.get("/api/exports/csv")
        assert csv_res.status_code == 200
        header_row = next(csv.reader(StringIO(csv_res.text.lstrip("\ufeff"))))
        assert header_row == ["Date", "Type", "Category", "Amount", "Currency", "Memo", "Wallet"]

        # Remove attachment via PUT remove_receipt=True
        rm_res = client.put(
            f"/api/transactions/{tx_id}",
            json={"remove_receipt": True},
        )
        assert rm_res.status_code == 200
        assert client.get(f"/api/transactions/{tx_id}/attachment").json()["has_receipt"] is False
        assert client.get("/api/transactions").json()["items"][0]["has_receipt"] is False

        # Re-attach then delete transaction to verify cleanup
        client.put(
            f"/api/transactions/{tx_id}",
            json={
                "receipt_data_url": sample_url_1,
                "receipt_filename": "struk_cleanup.jpg",
            },
        )
        assert client.delete(f"/api/transactions/{tx_id}").status_code == 200
        assert client.get(f"/api/transactions/{tx_id}/attachment").json()["has_receipt"] is False
