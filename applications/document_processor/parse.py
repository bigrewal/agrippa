"""Extract ordered, citeable text from one local document."""

import io
import base64
import json
import posixpath
import re
import sys
import zipfile

MAX_TEXT = 120_000
MAX_PAGES = 200
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DRAWING = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
PRESENTATION = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


class Figures:
    def __init__(self):
        self.items = []
        self.total = 0

    def add(self, data, label):
        if len(self.items) >= 12 or len(data) > 220_000 or self.total + len(data) > 1_300_000:
            return
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            mime = "image/png"
        elif data.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
        else:
            return
        from PIL import Image
        try:
            with Image.open(io.BytesIO(data)) as image:
                if image.width * image.height > 16_000_000:
                    return
                image.verify()
        except (OSError, SyntaxError, Image.DecompressionBombError):
            return
        self.total += len(data)
        self.items.append({"label": label, "mime": mime, "data": base64.b64encode(data).decode("ascii")})


class DocumentError(ValueError):
    pass


def pdf_text(data, figures):
    from pypdf import PdfReader
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = 16_000_000

    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        raise DocumentError("Password-protected files are unsupported.")
    if len(reader.pages) > MAX_PAGES:
        raise DocumentError("The document exceeds 200 pages.")
    for number, page in enumerate(reader.pages, 1):
        label = f"Page {number}"
        if len(figures.items) < 12:
            try:
                for index, image in enumerate(page.images[:12], 1):
                    figures.add(image.data, f"{label} · Figure {index}")
            except Exception:
                pass
        yield label, page.extract_text() or ""


def word_text(document):
    paragraphs = []
    for paragraph in document.iter(WORD + "p"):
        text = []
        for node in paragraph.iter():
            if node.tag == WORD + "t":
                text.append(node.text or "")
            elif node.tag in {WORD + "br", WORD + "cr", WORD + "tab"}:
                text.append("\t" if node.tag == WORD + "tab" else "\n")
        if text:
            paragraphs.append("".join(text))
    return "\n".join(paragraphs)


def office_figures(archive, load_xml, path, xml, label, figures):
    parts = posixpath.dirname(path)
    rels = posixpath.join(parts, "_rels", posixpath.basename(path) + ".rels")
    if rels not in archive.namelist():
        return
    targets = {
        item.get("Id"): item.get("Target", "")
        for item in load_xml(archive.read(rels)) if item.get("TargetMode") != "External" and item.get("Type", "").endswith("/image")
    }
    for index, node in enumerate(xml.iter(DRAWING + "blip"), 1):
        target = targets.get(node.get(REL + "embed"), "")
        image = posixpath.normpath(posixpath.join(parts, target)).lstrip("/")
        if re.fullmatch(r"(word|ppt)/media/[^/]+\.(png|jpeg|jpg)", image, re.IGNORECASE) and image in archive.namelist():
            if archive.getinfo(image).file_size <= 220_000:
                figures.add(archive.read(image), f"{label} · Figure {index}")


def slides(archive, load_xml, figures):
    presentation = load_xml(archive.read("ppt/presentation.xml"))
    relationships = load_xml(archive.read("ppt/_rels/presentation.xml.rels"))
    targets = {
        entry.get("Id"): entry.get("Target", "")
        for entry in relationships if entry.get("TargetMode") != "External"
    }
    entries = list(presentation.iter(PRESENTATION + "sldId"))
    if len(entries) > MAX_PAGES:
        raise DocumentError("The document exceeds 200 slides.")
    for number, entry in enumerate(entries, 1):
        target = targets.get(entry.get(REL + "id"), "")
        path = posixpath.normpath(posixpath.join("ppt", target)).lstrip("/")
        if not re.fullmatch(r"ppt/slides/[^/]+\.xml", path):
            raise DocumentError("The presentation contains an unsupported slide reference.")
        slide = load_xml(archive.read(path))
        lines = ["".join(child.text or "" for child in para.iter(DRAWING + "t")) for para in slide.iter(DRAWING + "p")]
        office_figures(archive, load_xml, path, slide, f"Slide {number}", figures)
        yield f"Slide {number}", "\n".join(lines)


def office_text(data, kind, figures):
    from defusedxml.ElementTree import fromstring

    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 2000 or sum(item.file_size for item in entries) > 40 * 1024 * 1024:
            raise DocumentError("The expanded Office document is too large.")
        if kind == "docx":
            document = fromstring(archive.read("word/document.xml"))
            if document.tag != WORD + "document":
                raise DocumentError("The file is not a supported Word document.")
            office_figures(archive, fromstring, "word/document.xml", document, "Document", figures)
            yield "Document text", word_text(document)
        else:
            yield from slides(archive, fromstring, figures)


def extract(data, kind):
    figures = Figures()
    parts = pdf_text(data, figures) if kind == "pdf" else office_text(data, kind, figures)
    result = []
    size = 0
    skipped = 0
    for label, text in parts:
        text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
        size += len(text)
        if size > MAX_TEXT:
            raise DocumentError("The document contains more than 120,000 characters of text.")
        if text:
            result.append({"label": label, "text": text})
        else:
            skipped += 1
    if not result and not figures.items:
        raise DocumentError("No selectable text was found. Upload a text version or a PDF with searchable text.")
    return {"parts": result, "skipped": skipped, "figures": figures.items}


if __name__ == "__main__":
    try:
        with open(sys.argv[1], "rb") as document:
            result = extract(document.read(), sys.argv[2])
    except ImportError:
        result = {"dependencyMissing": True}
    except DocumentError as error:
        result = {"error": str(error)}
    except Exception:
        result = {"error": "The document could not be read. Check the file format and export it again."}
    print(json.dumps(result, ensure_ascii=False))
