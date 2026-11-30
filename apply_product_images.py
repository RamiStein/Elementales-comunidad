import json
import re
import os

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ELEMENTALES_LOGO = "public/assets/brand/comunidad_emblem_clean.png"

# Reglas de mapeo ordenadas por especificidad
RULES = [
    # Activos locales exactos de Elementales Comunidad
    (r"aceite.*(oliva|extra virgen|lorenzo)|oliva", "public/assets/products/aceite_lorenzo_cabrera.jpg"),
    (r"yerba.*(mate|grapia|organica|barbacua|compuesta|suave|despalada|tradicional|yerbal)", "public/assets/products/yerba_grapia_1kg.jpg"),
    (r"\byerba\b|mezcla para el mate", "public/assets/products/yerba_grapia_1kg.jpg"),
    (r"arroz.*(yamani|caupolican|bomba|integral|blanco|organico)", "public/assets/products/arroz_caupolican.jpg"),
    (r"\barroz\b", "public/assets/products/arroz_caupolican.jpg"),
    (r"garbanzo", "public/assets/products/garbanzos_salve_tierra.jpg"),
    (r"lenteja", "public/assets/products/lentejas_salve_tierra.jpg"),
    (r"girgola|gírgola|shitake|shiitake|\bhongos?\b|champiñon", "public/assets/products/girgolas.png"),
    (r"frutilla", "public/assets/frutillas_ecotipa.jpg"),
    (r"cacao|chocolate|bonbon|bombon", "public/assets/products/cacao_bolivia.jpg"),

    # Almacén: Miel y endulzantes
    (r"miel|panal|polen", "https://images.unsplash.com/photo-1587049352846-4a222e784d38?auto=format&fit=crop&w=600&q=80"),
    (r"mascabo|azucar|azúcar|melaza", "https://images.unsplash.com/photo-1587049352846-4a222e784d38?auto=format&fit=crop&w=600&q=80"),

    # Sales agroecológicas y marinas
    (r"\bsal\b|himalaya|sal de piedra|sal marina", "https://images.unsplash.com/photo-1518110925495-5fe2fda0442c?auto=format&fit=crop&w=600&q=80"),

    # Harinas
    (r"harina.*(almendra|coco|avena|centeno|algarroba|arroz|trigo|integral|maiz|maíz|lino|sarraceno|garbanzo)", "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80"),
    (r"\bharinas?\b|almidon|almidón|fecula|fécula", "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80"),

    # Frutos secos
    (r"almendra", "https://images.unsplash.com/photo-1508061252445-5350f3ab0a55?auto=format&fit=crop&w=600&q=80"),
    (r"nuez|nueces|castaña|castana|avellana|pistacho|mani|maní|pasas? de uva|frutos? secos?", "https://images.unsplash.com/photo-1599599810769-bcde5a160d32?auto=format&fit=crop&w=600&q=80"),

    # Semillas
    (r"semillas?|chia|chía|lino|sesamo|sésamo|girasol|amapola|calabaza", "https://images.unsplash.com/photo-1508746829417-e6f548d8d6ed?auto=format&fit=crop&w=600&q=80"),

    # Cereales y legumbres
    (r"avena|granola|muesli|copos|cereal|quinoa|quínoa|trigo sarraceno|mijo|cebada|centeno", "https://images.unsplash.com/photo-1517093157656-b9ec91e3e0e7?auto=format&fit=crop&w=600&q=80"),
    (r"poroto|frijol|legumbre|aduki|alubia|mung|soja", "https://images.unsplash.com/photo-1551462147-ff29053bfc14?auto=format&fit=crop&w=600&q=80"),

    # Café e infusiones
    (r"cafe|café", "https://images.unsplash.com/photo-1559056199-641a0ac8b55e?auto=format&fit=crop&w=600&q=80"),
    (r"\bte\b|\bté\b|infusion|infusión|mate cocido|bancha|sencha|matcha|artemisa|boldo|carqueja|cola de caballo|diente de leon|eucalipt|marcela|melisa|manzanilla|yuyo|cedron|burrito|menta|poleo|lavanda", "https://images.unsplash.com/photo-1597481499750-3e6b22637e12?auto=format&fit=crop&w=600&q=80"),

    # Pastas y fideos
    (r"fideos?|pastas?|tallarines|spaghetti|fusilli|tirabuzon|penne|raviol|ñoqui", "https://images.unsplash.com/photo-1621996346565-e3d5d6281691?auto=format&fit=crop&w=600&q=80"),

    # Panificados, galletas y bollería
    (r"medialuna|croissant|pan dulce", "https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=600&q=80"),
    (r"pan\b|panes|panificado|baguette|hogaza|masa madre|pebete|lactal", "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80"),
    (r"gallet|cookie|biscuit|alfajor|snack|tostada|craker|cracker|pepa|budin|budín|muffin|arrolladito", "https://images.unsplash.com/photo-1558961363-fa8fdf82db35?auto=format&fit=crop&w=600&q=80"),

    # Lácteos y derivados
    (r"queso|parmesano|cremoso|sardo|gouda|brie|mozzarella|dambo|reggianito|provoleta|ricota", "https://images.unsplash.com/photo-1486297678162-eb2a19b0a32d?auto=format&fit=crop&w=600&q=80"),
    (r"yogur|yogurt|kefir|kéfir", "https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=600&q=80"),
    (r"leche|manteca|ghee|dulce de leche", "https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=600&q=80"),
    (r"huevo", "https://images.unsplash.com/photo-1516467508483-a7212febe31a?auto=format&fit=crop&w=600&q=80"),

    # Mermeladas, dulces y conservas
    (r"mermelada|dulce de|jalea|confitura", "https://images.unsplash.com/photo-1563227812-0ea4c22e6cc8?auto=format&fit=crop&w=600&q=80"),
    (r"conserva|escabeche|encurtido|pepinillo|chucrut|aceituna|pickles?|vinagre|salsa|tomate triturado|pure de tomate", "https://images.unsplash.com/photo-1589135233689-d5615d86295b?auto=format&fit=crop&w=600&q=80"),
    (r"tomate", "https://images.unsplash.com/photo-1592924357228-91a4daadcfea?auto=format&fit=crop&w=600&q=80"),

    # Aceites de cocina (otros)
    (r"aceite.*(girasol|coco|sesamo|sésamo|maiz|maíz)", "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=600&q=80"),

    # Especias y condimentos
    (r"aji|ají|pimenton|pimentón|oregano|orégano|comino|curry|pimienta|laurel", "https://images.unsplash.com/photo-1596040033229-a9821ebd058d?auto=format&fit=crop&w=600&q=80"),

    # Verduras específicas y de huerta
    (r"alcaucil|alcachofa", "https://images.unsplash.com/photo-1518977956812-cd3dbadaaf31?auto=format&fit=crop&w=600&q=80"),
    (r"esparrago|espárrago", "https://images.unsplash.com/photo-1515471209610-dae1c92d8777?auto=format&fit=crop&w=600&q=80"),
    (r"brocoli|brócoli|coliflor", "https://images.unsplash.com/photo-1459411621453-7b03977f4bfc?auto=format&fit=crop&w=600&q=80"),
    (r"choclo|maiz|maíz", "https://images.unsplash.com/photo-1551754655-cd27e38d2076?auto=format&fit=crop&w=600&q=80"),
    (r"zanahoria", "https://images.unsplash.com/photo-1598170845058-32b9d6a5da37?auto=format&fit=crop&w=600&q=80"),
    (r"papa\b|papas\b|batata|batatin|papines|ocas", "https://images.unsplash.com/photo-1518977676601-b53f82aba655?auto=format&fit=crop&w=600&q=80"),
    (r"cebolla|ajo\b|verdeo|puerro", "https://images.unsplash.com/photo-1580201092675-a0a6a6cafbb1?auto=format&fit=crop&w=600&q=80"),
    (r"zapallo|calabaza|anco|zucchini|zuccini|zapallito", "https://images.unsplash.com/photo-1570586435893-ab474b184078?auto=format&fit=crop&w=600&q=80"),
    (r"acelga|espinaca|lechuga|kale|rucula|rúcula|radicheta|achicoria|apio|canasta.*(verdura|familiar|huerta)", "https://images.unsplash.com/photo-1540420773420-3366772f4999?auto=format&fit=crop&w=600&q=80"),
    (r"albahaca|albahca|ciboulette|cilantro|perejil", "https://images.unsplash.com/photo-1600857544200-b2f666a9a2ec?auto=format&fit=crop&w=600&q=80"),
    (r"palta|aguacate", "https://images.unsplash.com/photo-1523049673857-eb18f1d7b578?auto=format&fit=crop&w=600&q=80"),
    (r"berenjena|morron|morrón|pimiento", "https://images.unsplash.com/photo-1528825871115-3581a5387919?auto=format&fit=crop&w=600&q=80"),
    (r"remolacha|nabo|rabano|rabanito", "https://images.unsplash.com/photo-1593105544559-ecb03bf76f82?auto=format&fit=crop&w=600&q=80"),
    (r"pepino", "https://images.unsplash.com/photo-1449300079323-02e209d9d3a6?auto=format&fit=crop&w=600&q=80"),
    (r"hinojo", "https://images.unsplash.com/photo-1592417817098-8f3d69104a49?auto=format&fit=crop&w=600&q=80"),
    (r"mandioca", "https://images.unsplash.com/photo-1598170845058-32b9d6a5da37?auto=format&fit=crop&w=600&q=80"),

    # Frutas
    (r"cereza", "https://images.unsplash.com/photo-1528821128474-27f963b062bf?auto=format&fit=crop&w=600&q=80"),
    (r"sandia|sandía", "https://images.unsplash.com/photo-1587049352846-4a222e784d38?auto=format&fit=crop&w=600&q=80"),
    (r"melon|melón", "https://images.unsplash.com/photo-1598170845058-32b9d6a5da37?auto=format&fit=crop&w=600&q=80"),
    (r"kiwi", "https://images.unsplash.com/photo-1585059895524-72359e06133a?auto=format&fit=crop&w=600&q=80"),
    (r"membrillo", "https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?auto=format&fit=crop&w=600&q=80"),
    (r"manzana", "https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?auto=format&fit=crop&w=600&q=80"),
    (r"banana|platano", "https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?auto=format&fit=crop&w=600&q=80"),
    (r"naranja|mandarina|limon|limón|pomelo|citrico|cítrico", "https://images.unsplash.com/photo-1557800636-894a64c1696f?auto=format&fit=crop&w=600&q=80"),
    (r"pera\b|peras\b|durazno|ciruela|uva|arándano|arandano|frambuesa", "https://images.unsplash.com/photo-1514756331096-242fdeb7004a?auto=format&fit=crop&w=600&q=80"),

    # Bebidas y jugos
    (r"jugo|kombucha|limonada|bebida|fermento|cerveza|sidra|vino|soda", "https://images.unsplash.com/photo-1622484216850-d667c4ec2646?auto=format&fit=crop&w=600&q=80"),

    # Salud, Bienestar & Cosmética Natural
    (r"jabon|jabón|shampoo|acondicionador|crema|balsamo|bálsamo|serum|pasta dental|cepillo|desodorante|cosmetica|cosmética|toallita", "https://images.unsplash.com/photo-1608248597359-3a322c332906?auto=format&fit=crop&w=600&q=80"),
    (r"oleo|óleo|aceites? esenciales?|perfumes? áuricos?|aurico|almohadilla|tintura|propoleo|propóleo|medicina|jarabe|gotas|pomada|ungüento", "https://images.unsplash.com/photo-1512290900672-1f41a877d9f7?auto=format&fit=crop&w=600&q=80"),

    # Inciensos y aromas
    (r"incienso|sahumerio|sahumo|copal|palo santo|resina|vela", "https://images.unsplash.com/photo-1602928321679-560bb453f190?auto=format&fit=crop&w=600&q=80"),

    # Cerámica, mates y artesanías
    (r"ceramica|cerámica|pocillo|taza|cuenco|plato|mate de|maceta|artesania|artesanía|tejido|textil", "https://images.unsplash.com/photo-1565193566173-7a0ee3dbe261?auto=format&fit=crop&w=600&q=80"),

    # Plantas & Huerta
    (r"planta|suculenta|cactus|aromatica|aromática|tierra abonada|humus|sustrato|semilla de huerta", "https://images.unsplash.com/photo-1485955900006-10f4d324d411?auto=format&fit=crop&w=600&q=80"),

    # Juguetes & Juegos
    (r"juguete|juego|madera|muñeco|titeres|rompecabezas", "https://images.unsplash.com/photo-1596461404969-9ae70f2830c1?auto=format&fit=crop&w=600&q=80"),

    # Macrobiótica, Jengibre, Cúrcuma / Algas
    (r"jengibre|curcuma|cúrcuma|alga|kombu|nori|wakame|agar agar|miso|umeboshi|tekka|gomasio|loto", "https://images.unsplash.com/photo-1615485290382-441e4d049cb5?auto=format&fit=crop&w=600&q=80"),
]

def find_image_for_product(prod):
    name = (prod.get('name') or '').lower()
    subcat = (prod.get('subcat') or '').lower()
    cat = (prod.get('category') or prod.get('categoria') or '').lower()
    combined = f"{name} {subcat} {cat}"

    for pattern, img_url in RULES:
        if re.search(pattern, combined, re.IGNORECASE):
            return img_url
            
    # Si no se encuentra foto específica: Logo oficial de Elementales Comunidad
    return ELEMENTALES_LOGO

def process_catalog():
    db_path = os.path.join(BASE_DIR, 'data', 'elementales_db.json')
    js_path = os.path.join(BASE_DIR, 'js', 'stock-local-data.js')

    if not os.path.exists(db_path):
        print(f"No se encontró {db_path}")
        return

    with open(db_path, 'r', encoding='utf-8') as f:
        db = json.load(f)

    prods = db.get('catalogo_stock_local', [])
    updated_prods = []
    
    photo_count = 0
    logo_count = 0

    for p in prods:
        chosen_img = find_image_for_product(p)
        p['img'] = chosen_img
        if chosen_img == ELEMENTALES_LOGO:
            logo_count += 1
        else:
            photo_count += 1
        updated_prods.append(p)

    db['catalogo_stock_local'] = updated_prods

    with open(db_path, 'w', encoding='utf-8') as f:
        json.dump(db, f, ensure_ascii=False, indent=2)

    print(f"Base de datos {db_path} actualizada con {len(updated_prods)} productos.")
    print(f" -> Con foto de producto específica: {photo_count}")
    print(f" -> Con logo oficial de Elementales: {logo_count}")

    # Ahora actualizar js/stock-local-data.js
    js_content = f"""// =========================================================================
// ELEMENTALES COMUNIDAD - STOCK LOCAL Y COMPRA SEMANAL
// Fuente: Google Sheets "stock local" (gid=1803932054)
// Total alimentos y productos cargados: {len(updated_prods)} productos
// Sincronizado con fotos y logo oficial de Elementales
// =========================================================================

const STOCK_LOCAL_PRODUCTS = {json.dumps(updated_prods, ensure_ascii=False, indent=2)};

// Exponer en entorno global
if (typeof window !== 'undefined') {{
  window.STOCK_LOCAL_PRODUCTS = STOCK_LOCAL_PRODUCTS;
}}
"""
    with open(js_path, 'w', encoding='utf-8') as f:
        f.write(js_content)

    print(f"Archivo {js_path} generado y actualizado con éxito.")

if __name__ == '__main__':
    process_catalog()
