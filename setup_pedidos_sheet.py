import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
import json
import os
import shutil

EXCEL_FILE = 'Copia de Lista Productos Local Actualizada color.xlsx'

wb = openpyxl.load_workbook(EXCEL_FILE)

# Crear o limpiar la hoja PEDIDOS
if 'PEDIDOS' in wb.sheetnames:
    ws = wb['PEDIDOS']
else:
    ws = wb.create_sheet(title='PEDIDOS', index=0) # Primera pestaña visible

# Encabezados de la hoja PEDIDOS
headers = [
    'ID Pedido',
    'Fecha',
    'Hora',
    'Cliente',
    'Teléfono',
    'Canal / Tienda',
    'Detalle de Alimentos',
    'Cant. Ítems',
    'Total ($)',
    'Forma de Pago',
    'Estado',
    'Retiro / Círculo',
    'Notas'
]

# Estilos profesionales para el encabezado
header_font = Font(name='Arial', size=10, bold=True, color='FFFFFF')
header_fill = PatternFill(start_color='1E4620', end_color='1E4620', fill_type='solid') # Verde bosque
header_align = Alignment(horizontal='center', vertical='center', wrap_text=True)

thin_border = Border(
    left=Side(style='thin', color='DDDDDD'),
    right=Side(style='thin', color='DDDDDD'),
    top=Side(style='thin', color='DDDDDD'),
    bottom=Side(style='thin', color='DDDDDD')
)

for col_idx, header in enumerate(headers, 1):
    cell = ws.cell(row=1, column=col_idx)
    cell.value = header
    cell.font = header_font
    cell.fill = header_fill
    cell.alignment = header_align
    cell.border = thin_border

ws.row_dimensions[1].height = 28

# Anchos recomendados de columnas
col_widths = {
    'A': 16, # ID Pedido
    'B': 13, # Fecha
    'C': 11, # Hora
    'D': 25, # Cliente
    'E': 18, # Teléfono
    'F': 16, # Canal / Tienda
    'G': 45, # Detalle Alimentos
    'H': 13, # Cant Ítems
    'I': 16, # Total ($)
    'J': 18, # Forma Pago
    'K': 14, # Estado
    'L': 28, # Retiro / Círculo
    'M': 30  # Notas
}

for col_letter, width in col_widths.items():
    ws.column_dimensions[col_letter].width = width

# Cargar pedidos existentes de data/elementales_db.json si los hay
if os.path.exists('data/elementales_db.json'):
    try:
        with open('data/elementales_db.json', 'r', encoding='utf-8') as f:
            db_data = json.load(f)
        orders = db_data.get('orders', [])
        
        for r_idx, o in enumerate(orders, 2):
            items_text = ", ".join([f"{it.get('qty', 1)}x {it.get('name', '')}" for it in o.get('items', [])])
            canal = o.get('storeType') or o.get('tipoCompra') or ('Mensual' if 'lunar' in str(o.get('id', '')).lower() else 'Semanal')
            retiro = o.get('circuloNombre') or o.get('nodoNombre') or o.get('deliveryType') or 'Nodo Loma Verde'
            
            row_data = [
                o.get('id', f"ORD-{o.get('number', r_idx)}"),
                o.get('dateStr', ''),
                o.get('timeStr', ''),
                o.get('clientName', 'Cliente'),
                o.get('clientPhone', ''),
                canal,
                items_text,
                o.get('totalItems', len(o.get('items', []))),
                o.get('total', 0),
                o.get('paymentMethod', 'Efectivo'),
                o.get('status', 'Pendiente'),
                retiro,
                o.get('notes', '')
            ]
            
            for c_idx, val in enumerate(row_data, 1):
                cell = ws.cell(row=r_idx, column=c_idx)
                cell.value = val
                cell.font = Font(name='Arial', size=9)
                cell.border = thin_border
                if c_idx in [1, 2, 3, 5, 6, 8, 10, 11]:
                    cell.alignment = Alignment(horizontal='center', vertical='center')
                elif c_idx == 9:
                    cell.alignment = Alignment(horizontal='right', vertical='center')
                    cell.number_format = '$#,##0'
                else:
                    cell.alignment = Alignment(horizontal='left', vertical='center')
    except Exception as e:
        print('Error cargando pedidos existentes:', e)

# Guardar en repositorio
wb.save(EXCEL_FILE)
print(f'Hoja PEDIDOS creada y guardada con éxito en {EXCEL_FILE}')

# Copiar a Desktop y Downloads
dest_desktop = r'C:\Users\Rami\Desktop\Copia de Lista Productos Local Actualizada color.xlsx'
dest_downloads = r'C:\Users\Rami\Downloads\Copia de Lista Productos Local Actualizada color.xlsx'

shutil.copy2(EXCEL_FILE, dest_desktop)
shutil.copy2(EXCEL_FILE, dest_downloads)
print('Copiado a Desktop y Downloads exitosamente!')
