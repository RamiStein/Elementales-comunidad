import os
import shutil
import datetime
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
EXCEL_FILENAME = 'Copia de Lista Productos Local Actualizada color.xlsx'
EXCEL_PATH = os.path.join(BASE_DIR, EXCEL_FILENAME)

DESKTOP_PATH = os.path.join(os.path.expanduser('~'), 'Desktop', EXCEL_FILENAME)
DOWNLOADS_PATH = os.path.join(os.path.expanduser('~'), 'Downloads', EXCEL_FILENAME)

HEADERS = [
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

HEADER_FONT = Font(name='Arial', size=10, bold=True, color='FFFFFF')
HEADER_FILL = PatternFill(start_color='1E4620', end_color='1E4620', fill_type='solid') # Verde bosque
HEADER_ALIGN = Alignment(horizontal='center', vertical='center', wrap_text=True)

THIN_BORDER = Border(
    left=Side(style='thin', color='DDDDDD'),
    right=Side(style='thin', color='DDDDDD'),
    top=Side(style='thin', color='DDDDDD'),
    bottom=Side(style='thin', color='DDDDDD')
)

COL_WIDTHS = {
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

def ensure_pedidos_sheet(wb):
    if 'PEDIDOS' in wb.sheetnames:
        ws = wb['PEDIDOS']
    else:
        ws = wb.create_sheet(title='PEDIDOS', index=0)
    
    # Asegurar encabezados
    ws.row_dimensions[1].height = 28
    for col_idx, header in enumerate(HEADERS, 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.value = header
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
        cell.alignment = HEADER_ALIGN
        cell.border = THIN_BORDER
        
    for col_letter, width in COL_WIDTHS.items():
        ws.column_dimensions[col_letter].width = width
        
    return ws

def format_order_row_data(order):
    order_id = str(order.get('id') or (f"ORD-{order.get('number', '')}" if order.get('number') else f"ORD-{int(datetime.datetime.now().timestamp())}"))
    
    now = datetime.datetime.now()
    fecha = order.get('dateStr') or now.strftime('%d/%m/%Y')
    hora = order.get('timeStr') or now.strftime('%H:%M')
    
    cliente = order.get('clientName') or order.get('nombre') or 'Cliente de Feria'
    telefono = order.get('clientPhone') or order.get('telefono') or ''
    
    # Determinar Canal
    canal = order.get('storeType') or order.get('tipoCompra') or ''
    if not canal:
        id_lower = order_id.lower()
        if 'lunar' in id_lower or 'mensual' in id_lower:
            canal = 'Mensual'
        elif 'frut' in id_lower:
            canal = 'Frutillas'
        elif 'local' in id_lower or 'feria' in id_lower:
            canal = 'Local'
        else:
            canal = 'Semanal'
            
    # Detalle de items
    items_raw = order.get('items', [])
    if isinstance(items_raw, list):
        items_text = ", ".join([f"{it.get('qty', 1)}x {it.get('name', '')}" for it in items_raw if it.get('name')])
        total_items = order.get('totalItems') or sum(int(it.get('qty', 1)) for it in items_raw)
    else:
        items_text = str(items_raw)
        total_items = order.get('totalItems', 1)
        
    try:
        total_val = float(order.get('total', 0))
    except (ValueError, TypeError):
        total_val = 0.0
        
    forma_pago = order.get('paymentMethod') or 'Efectivo'
    estado = order.get('status') or 'Pendiente'
    retiro = order.get('circuloNombre') or order.get('nodoNombre') or order.get('deliveryType') or 'Retiro en Nodo Loma Verde'
    notas = order.get('notes') or ''
    
    return [
        order_id,
        fecha,
        hora,
        cliente,
        telefono,
        canal,
        items_text,
        total_items,
        total_val,
        forma_pago,
        estado,
        retiro,
        notas
    ]

def write_row_cells(ws, row_idx, row_data):
    for c_idx, val in enumerate(row_data, 1):
        cell = ws.cell(row=row_idx, column=c_idx)
        cell.value = val
        cell.font = Font(name='Arial', size=9)
        cell.border = THIN_BORDER
        
        if c_idx in [1, 2, 3, 5, 6, 8, 10, 11]:
            cell.alignment = Alignment(horizontal='center', vertical='center')
        elif c_idx == 9: # Total ($)
            cell.alignment = Alignment(horizontal='right', vertical='center')
            cell.number_format = '$#,##0'
        else:
            cell.alignment = Alignment(horizontal='left', vertical='center')
            
    ws.row_dimensions[row_idx].height = 22

def append_or_update_order(order_data, excel_path=None):
    if not order_data:
        return False
        
    target_path = excel_path or EXCEL_PATH
    if not os.path.exists(target_path):
        print(f"[ExcelSync] Archivo no encontrado en {target_path}")
        return False
        
    try:
        wb = openpyxl.load_workbook(target_path)
        ws = ensure_pedidos_sheet(wb)
        
        row_data = format_order_row_data(order_data)
        order_id = row_data[0]
        
        target_row = None
        for r in range(2, ws.max_row + 1):
            val = ws.cell(row=r, column=1).value
            if val is not None and str(val).strip() == str(order_id).strip():
                target_row = r
                break
                
        if target_row is None:
            target_row = ws.max_row + 1
            for r in range(2, ws.max_row + 2):
                if ws.cell(row=r, column=1).value is None or str(ws.cell(row=r, column=1).value).strip() == '':
                    target_row = r
                    break

        write_row_cells(ws, target_row, row_data)
        wb.save(target_path)
        print(f"[ExcelSync] Pedido {order_id} registrado en fila {target_row} de {target_path}")
        
        replicate_to_user_folders(target_path)
        return True
        
    except Exception as e:
        print(f"[ExcelSync] Error guardando pedido en Excel: {e}")
        return False

def rewrite_all_orders(orders_list, excel_path=None):
    target_path = excel_path or EXCEL_PATH
    if not os.path.exists(target_path):
        print(f"[ExcelSync] Archivo no encontrado en {target_path}")
        return False
        
    try:
        wb = openpyxl.load_workbook(target_path)
        ws = ensure_pedidos_sheet(wb)
        
        # Limpiar filas existentes a partir de la fila 2
        while ws.max_row > 1:
            ws.delete_rows(2, ws.max_row)
            
        # Re-escribir pedidos
        for idx, order in enumerate(orders_list, 2):
            row_data = format_order_row_data(order)
            write_row_cells(ws, idx, row_data)
            
        wb.save(target_path)
        print(f"[ExcelSync] {len(orders_list)} pedidos sincronizados en {target_path}")
        
        replicate_to_user_folders(target_path)
        return True
        
    except Exception as e:
        print(f"[ExcelSync] Error reescribiendo pedidos en Excel: {e}")
        return False

def delete_order_from_excel(order_id, excel_path=None):
    if not order_id:
        return False
        
    target_path = excel_path or EXCEL_PATH
    if not os.path.exists(target_path):
        return False
        
    try:
        wb = openpyxl.load_workbook(target_path)
        if 'PEDIDOS' not in wb.sheetnames:
            return False
            
        ws = wb['PEDIDOS']
        target_row = None
        for r in range(2, ws.max_row + 1):
            val = ws.cell(row=r, column=1).value
            if val is not None and str(val).strip() == str(order_id).strip():
                target_row = r
                break
                
        if target_row:
            ws.delete_rows(target_row)
            wb.save(target_path)
            print(f"[ExcelSync] Pedido {order_id} eliminado de fila {target_row}")
            replicate_to_user_folders(target_path)
            return True
            
        return False
    except Exception as e:
        print(f"[ExcelSync] Error eliminando pedido de Excel: {e}")
        return False

def replicate_to_user_folders(source_path):
    try:
        desktop_dir = os.path.dirname(DESKTOP_PATH)
        if os.path.exists(desktop_dir):
            shutil.copy2(source_path, DESKTOP_PATH)
            print(f"[ExcelSync] Replicado a Escritorio: {DESKTOP_PATH}")
    except Exception as e:
        print(f"[ExcelSync] No se pudo copiar a Desktop: {e}")
        
    try:
        downloads_dir = os.path.dirname(DOWNLOADS_PATH)
        if os.path.exists(downloads_dir):
            shutil.copy2(source_path, DOWNLOADS_PATH)
            print(f"[ExcelSync] Replicado a Descargas: {DOWNLOADS_PATH}")
    except Exception as e:
        print(f"[ExcelSync] No se pudo copiar a Downloads: {e}")

def sync_all_orders(orders_list, excel_path=None):
    return rewrite_all_orders(orders_list, excel_path)
