import gzip
import hashlib
import hmac
import json
import os
import platform
import shutil
import socket
import threading
import time
import urllib.parse
import urllib.request
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.auth import obtener_usuario_actual
from app.core.database import Base, SessionLocal, engine, get_db
from app.models.estudio import Estudio

router = APIRouter(prefix="/noc", tags=["Central NOC & Soporte"])

DEFAULT_NOC_URL = "http://127.0.0.1:8200" if os.name == "nt" else "http://host.docker.internal:8200"
CENTRAL_NOC_URL = os.getenv("CENTRAL_NOC_URL", DEFAULT_NOC_URL).rstrip("/")
CENTRAL_HMAC_SECRET = os.getenv(
    "CENTRAL_MASTER_HMAC_SECRET", "MI_PACS_CENTRAL_HMAC_2026_SUPER_SECRETO"
).encode("utf-8")

BACKEND_ROOT = Path(__file__).resolve().parents[2]
IDENTITY_FILE = BACKEND_ROOT / "noc_node_identity.json"

_agent_started = False
_ultimo_dia_capsula_auto: Optional[str] = None


def _resolver_archivo_json_local(nombre_archivo: str) -> Path:
    ruta_cwd = Path(nombre_archivo)
    if ruta_cwd.exists():
        return ruta_cwd
    ruta_backend = BACKEND_ROOT / nombre_archivo
    if ruta_backend.exists():
        return ruta_backend
    return ruta_cwd


def obtener_dir_recuperacion_nas() -> Path:
    candidatos = [
        Path("/mnt/nas_externo"),
        Path("D:/MI_PACS_NAS_EXTERNAL"),
    ]
    for ruta in candidatos:
        if ruta.exists():
            recovery_dir = ruta / "_mipacs_sys_recovery"
            recovery_dir.mkdir(parents=True, exist_ok=True)
            return recovery_dir

    fallback = BACKEND_ROOT / "storage" / "_mipacs_sys_recovery"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def _json_serializador(obj: Any):
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, uuid.UUID):
        return str(obj)
    if isinstance(obj, bytes):
        return obj.decode("utf-8", errors="ignore")
    return str(obj)


def guardar_identidad(identidad: dict) -> dict:
    try:
        IDENTITY_FILE.write_text(json.dumps(identidad, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception as e:
        print(f"[NOC] Aviso escribiendo identidad local: {e}")
    return identidad


def obtener_o_crear_identidad() -> dict:
    if IDENTITY_FILE.exists():
        try:
            data = json.loads(IDENTITY_FILE.read_text(encoding="utf-8"))
            if data.get("server_uuid"):
                return data
        except Exception:
            pass

    capsula_path = obtener_dir_recuperacion_nas() / "server_identity_capsule.json"
    if capsula_path.exists():
        try:
            capsula = json.loads(capsula_path.read_text(encoding="utf-8"))
            if capsula.get("identidad", {}).get("server_uuid"):
                identidad_recuperada = capsula["identidad"]
                guardar_identidad(identidad_recuperada)
                print(f"[NOC] Identidad recuperada automáticamente desde NAS: {identidad_recuperada['server_uuid']}")
                return identidad_recuperada
        except Exception as e:
            print(f"[NOC] No se pudo leer cápsula NAS en arranque: {e}")

    lat_env = os.getenv("MIPACS_LAT")
    lng_env = os.getenv("MIPACS_LNG")
    identidad = {
        "server_uuid": f"MIPACS-{uuid.uuid4().hex[:12].upper()}",
        "cliente_nombre": os.getenv("MIPACS_CLIENTE_NOMBRE", f"Servidor MI_PACS ({socket.gethostname()})"),
        "pais": os.getenv("MIPACS_PAIS") or None,
        "ciudad": os.getenv("MIPACS_CIUDAD") or None,
        "lat": float(lat_env) if lat_env else None,
        "lng": float(lng_env) if lng_env else None,
        "contacto_sitio": os.getenv("MIPACS_CONTACTO", ""),
        "central_noc_url": CENTRAL_NOC_URL,
        "version_mipacs": "v3.1-MPR3D",
    }
    guardar_identidad(identidad)
    return identidad


def resolver_url_central(identidad: Optional[dict] = None) -> str:
    if identidad and identidad.get("central_noc_url"):
        return str(identidad["central_noc_url"]).rstrip("/")
    return CENTRAL_NOC_URL


def solicitar_central_firmado(
    method: str,
    endpoint: str,
    payload: Optional[dict] = None,
    query_params: Optional[dict] = None,
    url_base: Optional[str] = None,
) -> Any:
    destino = (url_base or resolver_url_central()).rstrip("/")
    url = f"{destino}{endpoint}"
    if query_params:
        url = f"{url}?{urllib.parse.urlencode(query_params)}"

    if payload is not None:
        raw_body = json.dumps(payload, ensure_ascii=False, default=_json_serializador).encode("utf-8")
    else:
        raw_body = b""

    timestamp = str(int(time.time()))
    mensaje = f"{timestamp}.".encode("utf-8") + raw_body
    firma = hmac.new(CENTRAL_HMAC_SECRET, mensaje, hashlib.sha256).hexdigest()

    headers = {
        "X-Mipacs-Timestamp": timestamp,
        "X-Mipacs-Signature": firma,
    }
    if payload is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(
        url,
        data=raw_body if method.upper() != "GET" else None,
        method=method.upper(),
        headers=headers,
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8"))


def enviar_paquete_firmado(endpoint: str, payload: dict, url_base: Optional[str] = None) -> dict:
    return solicitar_central_firmado("POST", endpoint, payload=payload, url_base=url_base)


# =========================================================
# CÁPSULA DE PORTABILIDAD Y AUTO-RECUPERACIÓN (NAS + DB)
# =========================================================
def _leer_configuracion_operativa_actual() -> dict:
    perfil_data = {}
    ruta_perfil = _resolver_archivo_json_local("perfil_institucion.json")
    if ruta_perfil.exists():
        try:
            perfil_data = json.loads(ruta_perfil.read_text(encoding="utf-8"))
        except Exception:
            pass

    backup_json_data = {}
    ruta_backup_cfg = _resolver_archivo_json_local("backup_config.json")
    if ruta_backup_cfg.exists():
        try:
            backup_json_data = json.loads(ruta_backup_cfg.read_text(encoding="utf-8"))
        except Exception:
            pass

    dicom_data = {"ae_title": "MIPACS", "ip": "127.0.0.1", "port": 11112, "client_ae": "WEASIS"}
    nodos_dicom_data = []
    pacs_data = {"hora_backup": "01:00", "umbral_purga": 80}

    db = SessionLocal()
    try:
        from app.crud.dicom_config_crud import get_config, get_nodos
        from app.models.dicom_config import NodoDestinoDicom

        cfg = get_config(db)
        if cfg:
            dicom_data = {
                "ae_title": getattr(cfg, "ae_title", "MIPACS"),
                "ip": getattr(cfg, "ip", "127.0.0.1"),
                "port": int(getattr(cfg, "port", 11112)),
                "client_ae": getattr(cfg, "client_ae", "WEASIS"),
            }

        cols_nodo = [c.name for c in NodoDestinoDicom.__table__.columns if c.name != "id"]
        for nodo in get_nodos(db):
            nodos_dicom_data.append({col: getattr(nodo, col, None) for col in cols_nodo})
    except Exception:
        pass

    try:
        from app.models.pacs_config import PACSConfig
        pc = db.query(PACSConfig).first()
        if pc:
            pacs_data = {
                "hora_backup": getattr(pc, "hora_backup", "01:00"),
                "umbral_purga": int(getattr(pc, "umbral_purga", 80)),
            }
    except Exception:
        pass
    finally:
        db.close()

    return {
        "perfil_institucion": perfil_data,
        "backup_config_json": backup_json_data,
        "dicom_config": dicom_data,
        "nodos_destino_dicom": nodos_dicom_data,
        "pacs_config": pacs_data,
    }


def generar_capsula_migracion(incluir_base_datos: bool = True) -> dict:
    recovery_dir = obtener_dir_recuperacion_nas()
    identidad = obtener_o_crear_identidad()
    config_operativa = _leer_configuracion_operativa_actual()

    capsula_identidad = {
        "generado_utc": datetime.now(timezone.utc).isoformat(),
        "hostname_origen": socket.gethostname(),
        "identidad": identidad,
        "configuracion_operativa": config_operativa,
    }
    archivo_id = recovery_dir / "server_identity_capsule.json"
    archivo_id.write_text(
        json.dumps(capsula_identidad, indent=2, ensure_ascii=False, default=_json_serializador),
        encoding="utf-8",
    )

    tablas_exportadas = {}
    db_snapshot_bytes = 0

    if incluir_base_datos:
        tablas_dump = {}
        with engine.connect() as conn:
            for table in Base.metadata.sorted_tables:
                try:
                    rows = conn.execute(table.select()).mappings().all()
                    tablas_dump[table.name] = [dict(r) for r in rows]
                    tablas_exportadas[table.name] = len(rows)
                except Exception as e:
                    print(f"[NOC] Aviso exportando tabla {table.name}: {e}")

        paquete_db = {
            "generado_utc": datetime.now(timezone.utc).isoformat(),
            "server_uuid": identidad["server_uuid"],
            "motor": engine.dialect.name,
            "tablas": tablas_dump,
        }
        archivo_db = recovery_dir / "mipacs_db_snapshot.json.gz"
        raw_json = json.dumps(paquete_db, ensure_ascii=False, default=_json_serializador).encode("utf-8")
        with gzip.open(archivo_db, "wb", compresslevel=6) as gz:
            gz.write(raw_json)
        db_snapshot_bytes = archivo_db.stat().st_size

    return {
        "ruta_capsula": str(recovery_dir),
        "server_uuid": identidad["server_uuid"],
        "generado_utc": capsula_identidad["generado_utc"],
        "db_incluida": incluir_base_datos,
        "db_snapshot_kb": round(db_snapshot_bytes / 1024, 2),
        "conteo_tablas": tablas_exportadas,
    }


def aplicar_configuracion_restaurada(identidad: dict, config_op: dict, recargar_servicios: bool = False):
    if identidad and identidad.get("server_uuid"):
        guardar_identidad(identidad)

    perfil_data = config_op.get("perfil_institucion")
    if isinstance(perfil_data, dict) and perfil_data:
        try:
            ruta_perfil = _resolver_archivo_json_local("perfil_institucion.json")
            ruta_perfil.write_text(json.dumps(perfil_data, indent=4, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    backup_json_data = config_op.get("backup_config_json")
    if isinstance(backup_json_data, dict) and backup_json_data:
        try:
            ruta_backup = _resolver_archivo_json_local("backup_config.json")
            ruta_backup.write_text(json.dumps(backup_json_data, indent=4, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    db = SessionLocal()
    try:
        dicom_cfg = config_op.get("dicom_config")
        if isinstance(dicom_cfg, dict) and dicom_cfg.get("ae_title"):
            from app.crud.dicom_config_crud import get_config, create_default_config
            cfg = get_config(db) or create_default_config(db)
            cfg.ae_title = dicom_cfg["ae_title"]
            cfg.ip = dicom_cfg.get("ip", cfg.ip)
            cfg.port = int(dicom_cfg.get("port", 11112))
            cfg.client_ae = dicom_cfg.get("client_ae", cfg.client_ae)
            db.commit()

            if recargar_servicios:
                try:
                    from app.services.dicom_service import reiniciar_servidor_dicom
                    reiniciar_servidor_dicom(cfg.ae_title, cfg.port)
                except Exception:
                    pass

        nodos_guardados = config_op.get("nodos_destino_dicom")
        if isinstance(nodos_guardados, list) and nodos_guardados:
            from app.models.dicom_config import NodoDestinoDicom
            existentes = db.query(NodoDestinoDicom).all()
            claves_existentes = {
                (getattr(n, "ae_title", ""), getattr(n, "ip", ""), getattr(n, "port", 0))
                for n in existentes
            }
            cols_validas = {c.name for c in NodoDestinoDicom.__table__.columns if c.name != "id"}
            for item in nodos_guardados:
                clave = (item.get("ae_title", ""), item.get("ip", ""), item.get("port", 0))
                if clave not in claves_existentes:
                    filtrado = {k: v for k, v in item.items() if k in cols_validas}
                    db.add(NodoDestinoDicom(**filtrado))
            db.commit()

        pacs_cfg = config_op.get("pacs_config")
        if isinstance(pacs_cfg, dict) and pacs_cfg.get("hora_backup"):
            from app.models.pacs_config import PACSConfig
            pc = db.query(PACSConfig).first()
            if not pc:
                pc = PACSConfig()
                db.add(pc)
            pc.hora_backup = pacs_cfg["hora_backup"]
            pc.umbral_purga = int(pacs_cfg.get("umbral_purga", 80))
            db.commit()

            if recargar_servicios:
                try:
                    from app.services.scheduler_service import reprogramar_cron_backup
                    reprogramar_cron_backup(pc.hora_backup)
                except Exception:
                    pass
    except Exception as e:
        db.rollback()
        print(f"[NOC] Aviso aplicando config restaurada: {e}")
    finally:
        db.close()


def restaurar_base_datos_desde_capsula() -> dict:
    archivo_db = obtener_dir_recuperacion_nas() / "mipacs_db_snapshot.json.gz"
    if not archivo_db.exists():
        raise FileNotFoundError("No se encontró mipacs_db_snapshot.json.gz en el NAS externo.")

    with gzip.open(archivo_db, "rb") as gz:
        paquete = json.loads(gz.read().decode("utf-8"))

    tablas_data = paquete.get("tablas", {})
    insertados = {}

    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            filas = tablas_data.get(table.name, [])
            if not filas:
                continue

            cols_validas = {c.name for c in table.columns}
            ids_existentes = set()
            if "id" in cols_validas:
                res = conn.execute(text(f"SELECT id FROM {table.name}")).fetchall()
                ids_existentes = {r[0] for r in res}

            nuevas = []
            for fila in filas:
                limpia = {}
                for k, v in fila.items():
                    if k not in cols_validas:
                        continue
                    col_obj = table.c[k]
                    if isinstance(v, str) and hasattr(col_obj.type, "python_type"):
                        try:
                            if col_obj.type.python_type is datetime:
                                v = datetime.fromisoformat(v)
                            elif col_obj.type.python_type is date:
                                v = date.fromisoformat(v[:10])
                        except Exception:
                            pass
                    limpia[k] = v

                if "id" in limpia and limpia["id"] in ids_existentes:
                    continue
                nuevas.append(limpia)

            if nuevas:
                conn.execute(table.insert(), nuevas)
            insertados[table.name] = len(nuevas)

        if engine.dialect.name == "postgresql":
            for table in Base.metadata.sorted_tables:
                if "id" in table.c:
                    try:
                        conn.execute(
                            text(
                                f"SELECT setval(pg_get_serial_sequence('{table.name}', 'id'), "
                                f"COALESCE((SELECT MAX(id) FROM {table.name}), 1), "
                                f"(SELECT MAX(id) IS NOT NULL FROM {table.name}))"
                            )
                        )
                    except Exception:
                        pass

    return {"tablas_restauradas": insertados, "generado_utc": paquete.get("generado_utc")}


def auto_restaurar_config_en_arranque():
    if IDENTITY_FILE.exists():
        return
    capsula_path = obtener_dir_recuperacion_nas() / "server_identity_capsule.json"
    if not capsula_path.exists():
        return
    try:
        capsula = json.loads(capsula_path.read_text(encoding="utf-8"))
        aplicar_configuracion_restaurada(
            capsula.get("identidad", {}),
            capsula.get("configuracion_operativa", {}),
            recargar_servicios=False,
        )
        print("[NOC] Configuración institucional, DICOM e identidad restauradas automáticamente desde NAS.")
    except Exception as e:
        print(f"[NOC] Error en auto-restauración de arranque: {e}")


# =========================================================
# INVENTARIO DE HARDWARE, NAS Y DICOM
# =========================================================
def _obtener_modelo_cpu() -> str:
    if os.path.exists("/proc/cpuinfo"):
        try:
            with open("/proc/cpuinfo", "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if "model name" in line:
                        return line.split(":", 1)[1].strip()
        except Exception:
            pass
    return platform.processor() or platform.machine() or "CPU Estándar"


def _obtener_memoria_sistema() -> tuple[float, float]:
    try:
        import psutil  # type: ignore
        vm = psutil.virtual_memory()
        return round(vm.total / (1024 ** 3), 2), float(vm.percent)
    except Exception:
        pass

    if os.path.exists("/proc/meminfo"):
        try:
            mem = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    parts = line.split(":")
                    if len(parts) == 2:
                        mem[parts[0].strip()] = int(parts[1].strip().split()[0])
            total_kb = mem.get("MemTotal", 0)
            avail_kb = mem.get("MemAvailable", mem.get("MemFree", 0))
            if total_kb > 0:
                total_gb = round(total_kb / (1024 ** 2), 2)
                used_pct = round(((total_kb - avail_kb) / total_kb) * 100.0, 1)
                return total_gb, used_pct
        except Exception:
            pass

    return 0.0, 0.0


def obtener_info_dicom(db: Session) -> dict:
    puerto = 11112
    ae_title = "MIPACS"
    try:
        from app.crud.dicom_config_crud import get_config
        cfg = get_config(db)
        if cfg:
            if getattr(cfg, "port", None):
                puerto = int(cfg.port)
            ae_title = getattr(cfg, "ae_title", None) or "MIPACS"
    except Exception:
        pass

    activo = False
    try:
        with socket.create_connection(("127.0.0.1", puerto), timeout=1.0):
            activo = True
    except Exception:
        activo = False

    return {"dicom_activo": activo, "puerto_dicom": puerto, "ae_title_dicom": ae_title}


def recolectar_inventario_y_metricas() -> dict:
    ruta_nas = "/mnt/nas_externo" if os.path.exists("/mnt/nas_externo") else "D:/MI_PACS_NAS_EXTERNAL"
    if not os.path.exists(ruta_nas):
        ruta_nas = "D:/" if os.name == "nt" else "/"
    try:
        total_bytes, _, free_bytes = shutil.disk_usage(ruta_nas)
        nas_total_gb = round(total_bytes / (1024 ** 3), 2)
        nas_libre_gb = round(free_bytes / (1024 ** 3), 2)
    except Exception:
        nas_total_gb = 0.0
        nas_libre_gb = 0.0

    ram_total_gb, ram_pct = _obtener_memoria_sistema()
    cpu_pct = 10.0
    try:
        import psutil  # type: ignore
        cpu_pct = float(psutil.cpu_percent(interval=0.2))
    except Exception:
        if hasattr(os, "getloadavg"):
            try:
                cpu_pct = round(min(100.0, os.getloadavg()[0] * 15.0), 1)
            except Exception:
                pass

    estudios_24h = 0
    total_estudios = 0
    total_pacientes = 0
    dicom_info = {"dicom_activo": True, "puerto_dicom": 11112, "ae_title_dicom": "MIPACS"}

    db = SessionLocal()
    try:
        dicom_info = obtener_info_dicom(db)
        total_estudios = db.query(Estudio).count()
        hace_24h = datetime.now(timezone.utc) - timedelta(hours=24)
        if hasattr(Estudio, "fecha_creacion"):
            estudios_24h = db.query(Estudio).filter(Estudio.fecha_creacion >= hace_24h).count()
        else:
            estudios_24h = total_estudios

        try:
            from app.models.paciente import Paciente
            total_pacientes = db.query(Paciente).count()
        except Exception:
            total_pacientes = 0
    except Exception:
        pass
    finally:
        db.close()

    return {
        "hostname": socket.gethostname(),
        "so_info": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "cpu_modelo": _obtener_modelo_cpu(),
        "nucleos_cpu": os.cpu_count() or 1,
        "ram_total_gb": ram_total_gb,
        "cpu_pct": cpu_pct,
        "ram_pct": ram_pct,
        "disco_nas_total_gb": nas_total_gb,
        "disco_nas_libre_gb": nas_libre_gb,
        "ruta_nas_monitoreada": ruta_nas,
        "dicom_activo": dicom_info["dicom_activo"],
        "ae_title_dicom": dicom_info["ae_title_dicom"],
        "puerto_dicom": dicom_info["puerto_dicom"],
        "estudios_24h": estudios_24h,
        "total_estudios_historico": total_estudios,
        "total_pacientes_historico": total_pacientes,
        "errores_24h": 0,
        "python_version": platform.python_version(),
    }


def construir_payload_registro(identidad: dict, inv: dict) -> dict:
    inv_con_config = {
        **inv,
        "config_backup": _leer_configuracion_operativa_actual(),
    }
    return {
        "server_uuid": identidad["server_uuid"],
        "cliente_nombre": identidad["cliente_nombre"],
        "pais": identidad.get("pais") or None,
        "ciudad": identidad.get("ciudad") or None,
        "lat": identidad.get("lat"),
        "lng": identidad.get("lng"),
        "version_mipacs": identidad.get("version_mipacs", "v3.1-MPR3D"),
        "so_info": inv["so_info"],
        "hostname": inv["hostname"],
        "cpu_modelo": inv["cpu_modelo"],
        "nucleos_cpu": inv["nucleos_cpu"],
        "ram_total_gb": inv["ram_total_gb"],
        "cpu_pct": inv["cpu_pct"],
        "ram_pct": inv["ram_pct"],
        "disco_nas_total_gb": inv["disco_nas_total_gb"],
        "disco_nas_libre_gb": inv["disco_nas_libre_gb"],
        "dicom_activo": inv["dicom_activo"],
        "ae_title_dicom": inv["ae_title_dicom"],
        "puerto_dicom": inv["puerto_dicom"],
        "total_estudios_historico": inv["total_estudios_historico"],
        "total_pacientes_historico": inv["total_pacientes_historico"],
        "contacto_sitio": identidad.get("contacto_sitio", ""),
        "inventario_completo": inv_con_config,
    }


def _ciclo_telemetria_background():
    global _ultimo_dia_capsula_auto
    registrado = False

    while True:
        try:
            identidad = obtener_o_crear_identidad()
            url_central = resolver_url_central(identidad)
            inv = recolectar_inventario_y_metricas()

            if not registrado:
                enviar_paquete_firmado(
                    "/api/v1/nodes/register",
                    construir_payload_registro(identidad, inv),
                    url_base=url_central,
                )
                registrado = True

            enviar_paquete_firmado(
                "/api/v1/telemetry/heartbeat",
                {
                    "server_uuid": identidad["server_uuid"],
                    "version_mipacs": identidad.get("version_mipacs", "v3.1-MPR3D"),
                    "cpu_pct": inv["cpu_pct"],
                    "ram_pct": inv["ram_pct"],
                    "disco_nas_libre_gb": inv["disco_nas_libre_gb"],
                    "dicom_activo": inv["dicom_activo"],
                    "estudios_24h": inv["estudios_24h"],
                    "errores_24h": inv["errores_24h"],
                },
                url_base=url_central,
            )

            ahora_local = datetime.now()
            hoy_str = ahora_local.strftime("%Y-%m-%d")
            if ahora_local.hour == 1 and ahora_local.minute >= 45 and _ultimo_dia_capsula_auto != hoy_str:
                generar_capsula_migracion(incluir_base_datos=True)
                _ultimo_dia_capsula_auto = hoy_str
                print(f"[NOC] Cápsula nocturna de sistema generada exitosamente ({hoy_str} 01:45).")
        except Exception:
            registrado = False

        time.sleep(30)


def iniciar_agente_noc():
    global _agent_started
    if _agent_started:
        return
    _agent_started = True
    hilo = threading.Thread(
        target=_ciclo_telemetria_background,
        daemon=True,
        name="MIPACS-NOC-Agent",
    )
    hilo.start()


def _validar_superadmin(usuario: Any):
    rol = usuario.get("rol", "") if isinstance(usuario, dict) else getattr(usuario, "rol", "")
    if str(rol).lower().strip() != "superadmin":
        raise HTTPException(status_code=403, detail="Acceso exclusivo para Super Administrador.")


# =========================================================
# ENDPOINTS DE AUTO-REGISTRO, INVENTARIO Y RECUPERACIÓN (SUPERADMIN)
# =========================================================
class RegistroInventarioIn(BaseModel):
    cliente_nombre: str
    ciudad: Optional[str] = None
    pais: Optional[str] = None
    contacto_sitio: Optional[str] = ""
    central_noc_url: Optional[str] = None
    regenerar_uuid: bool = False


class RestaurarCapsulaIn(BaseModel):
    origen: str = "nas"
    incluir_base_datos: bool = False
    server_uuid_objetivo: Optional[str] = None


@router.get("/config-nodo")
def obtener_configuracion_nodo(usuario=Depends(obtener_usuario_actual)):
    _validar_superadmin(usuario)
    identidad = obtener_o_crear_identidad()
    inventario = recolectar_inventario_y_metricas()

    recovery_dir = obtener_dir_recuperacion_nas()
    id_cap = recovery_dir / "server_identity_capsule.json"
    db_cap = recovery_dir / "mipacs_db_snapshot.json.gz"

    estado_capsula = {
        "existe_identidad": id_cap.exists(),
        "existe_db": db_cap.exists(),
        "ruta": str(recovery_dir),
        "fecha_capsula": None,
        "db_kb": round(db_cap.stat().st_size / 1024, 2) if db_cap.exists() else 0,
    }
    if id_cap.exists():
        try:
            meta = json.loads(id_cap.read_text(encoding="utf-8"))
            estado_capsula["fecha_capsula"] = meta.get("generado_utc")
            estado_capsula["uuid_en_nas"] = meta.get("identidad", {}).get("server_uuid")
        except Exception:
            pass

    return {
        "identidad": identidad,
        "inventario_detectado": inventario,
        "estado_capsula": estado_capsula,
    }


@router.post("/registrar-inventario")
def registrar_e_inventariar_servidor(
    payload: RegistroInventarioIn,
    usuario=Depends(obtener_usuario_actual),
):
    _validar_superadmin(usuario)
    identidad = obtener_o_crear_identidad()

    if payload.regenerar_uuid:
        identidad["server_uuid"] = f"MIPACS-{uuid.uuid4().hex[:12].upper()}"

    identidad["cliente_nombre"] = payload.cliente_nombre.strip() or identidad["cliente_nombre"]
    identidad["ciudad"] = payload.ciudad.strip() if payload.ciudad and payload.ciudad.strip() else None
    identidad["pais"] = payload.pais.strip() if payload.pais and payload.pais.strip() else None
    identidad["contacto_sitio"] = (payload.contacto_sitio or "").strip()

    if payload.central_noc_url and payload.central_noc_url.strip():
        identidad["central_noc_url"] = payload.central_noc_url.strip().rstrip("/")

    if payload.ciudad or payload.pais:
        identidad["lat"] = None
        identidad["lng"] = None

    guardar_identidad(identidad)
    generar_capsula_migracion(incluir_base_datos=False)

    inventario = recolectar_inventario_y_metricas()
    url_central = resolver_url_central(identidad)

    try:
        resp_registro = enviar_paquete_firmado(
            "/api/v1/nodes/register",
            construir_payload_registro(identidad, inventario),
            url_base=url_central,
        )
        enviar_paquete_firmado(
            "/api/v1/telemetry/heartbeat",
            {
                "server_uuid": identidad["server_uuid"],
                "version_mipacs": identidad.get("version_mipacs", "v3.1-MPR3D"),
                "cpu_pct": inventario["cpu_pct"],
                "ram_pct": inventario["ram_pct"],
                "disco_nas_libre_gb": inventario["disco_nas_libre_gb"],
                "dicom_activo": inventario["dicom_activo"],
                "estudios_24h": inventario["estudios_24h"],
                "errores_24h": inventario["errores_24h"],
            },
            url_base=url_central,
        )
        return {
            "status": "ok",
            "server_uuid": identidad["server_uuid"],
            "geo_asignada": resp_registro.get("geo", {}),
            "inventario_enviado": inventario,
            "mensaje": "Servidor registrado, inventariado y respaldado en NAS correctamente.",
        }
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"Error conectando con MI_PACS Central ({url_central}): {str(e)}",
        )


@router.post("/generar-capsula")
def endpoint_generar_capsula(usuario=Depends(obtener_usuario_actual)):
    _validar_superadmin(usuario)
    try:
        res = generar_capsula_migracion(incluir_base_datos=True)
        return {
            "status": "ok",
            "mensaje": f"Cápsula completa generada en NAS ({res['db_snapshot_kb']} KB).",
            **res,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error generando cápsula de migración: {str(e)}")


@router.post("/restaurar-capsula")
def endpoint_restaurar_capsula(
    payload: RestaurarCapsulaIn,
    usuario=Depends(obtener_usuario_actual),
):
    _validar_superadmin(usuario)
    identidad_actual = obtener_o_crear_identidad()

    if payload.origen == "central":
        url_central = resolver_url_central(identidad_actual)
        try:
            resp = enviar_paquete_firmado(
                "/api/v1/nodes/restore-config",
                {
                    "server_uuid": (payload.server_uuid_objetivo or identidad_actual["server_uuid"]).strip(),
                    "hostname": socket.gethostname(),
                },
                url_base=url_central,
            )
            aplicar_configuracion_restaurada(
                resp.get("identidad", {}),
                resp.get("configuracion_operativa", {}),
                recargar_servicios=True,
            )
            return {
                "status": "ok",
                "mensaje": f"Configuración y DICOM recuperados desde MI_PACS Central (UUID: {resp.get('identidad', {}).get('server_uuid')}).",
            }
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"No se pudo recuperar desde Central NOC: {str(e)}")

    capsula_path = obtener_dir_recuperacion_nas() / "server_identity_capsule.json"
    if not capsula_path.exists():
        raise HTTPException(status_code=404, detail="No existe cápsula previa en el NAS externo.")

    try:
        capsula = json.loads(capsula_path.read_text(encoding="utf-8"))
        aplicar_configuracion_restaurada(
            capsula.get("identidad", {}),
            capsula.get("configuracion_operativa", {}),
            recargar_servicios=True,
        )
        detalle_db = ""
        if payload.incluir_base_datos:
            res_db = restaurar_base_datos_desde_capsula()
            total_filas = sum(res_db.get("tablas_restauradas", {}).values())
            detalle_db = f" + {total_filas} registros de PostgreSQL importados."

        return {
            "status": "ok",
            "mensaje": f"Configuración restaurada desde NAS (UUID: {capsula.get('identidad', {}).get('server_uuid')}){detalle_db}",
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error restaurando desde NAS: {str(e)}")


# =========================================================
# ENDPOINTS DE MESA DE AYUDA, CHAT Y ESCRITORIO REMOTO WEBRTC
# =========================================================
class SolicitudSoporteIn(BaseModel):
    modulo: str = "VISOR_MPR3D"
    prioridad: str = "ALTA"
    descripcion: str
    diagnostico_cliente: Optional[Dict[str, Any]] = {}


class MensajeChatHospitalIn(BaseModel):
    mensaje: str


class AutorizarRemotoIn(BaseModel):
    codigo_ticket: str


def _extraer_datos_usuario(usuario: Any) -> tuple[str, str]:
    if isinstance(usuario, dict):
        nombre = usuario.get("nombre") or usuario.get("username") or "Usuario Clínico"
        rol = usuario.get("rol", "medico")
    else:
        nombre = getattr(usuario, "nombre", None) or getattr(usuario, "username", None) or "Usuario Clínico"
        rol = getattr(usuario, "rol", "medico")
    return str(nombre), str(rol)


def _construir_ws_webrtc_firmado(url_central: str, session_id: str, server_uuid: str) -> str:
    base_navegador = url_central.replace("host.docker.internal", "127.0.0.1")
    if base_navegador.startswith("https://"):
        ws_base = "wss://" + base_navegador[len("https://"):]
    elif base_navegador.startswith("http://"):
        ws_base = "ws://" + base_navegador[len("http://"):]
    else:
        ws_base = f"ws://{base_navegador}"

    ts = str(int(time.time()))
    sig = hmac.new(
        CENTRAL_HMAC_SECRET, f"{ts}.{session_id}.{server_uuid}".encode("utf-8"), hashlib.sha256
    ).hexdigest()
    query = urllib.parse.urlencode({"server_uuid": server_uuid, "ts": ts, "sig": sig})
    return f"{ws_base.rstrip('/')}/ws/webrtc/{urllib.parse.quote(session_id)}/host?{query}"


@router.post("/solicitar-soporte")
def solicitar_soporte_remoto(
    payload: SolicitudSoporteIn,
    usuario=Depends(obtener_usuario_actual),
    db: Session = Depends(get_db),
):
    identidad = obtener_o_crear_identidad()
    inventario = recolectar_inventario_y_metricas()
    url_central = resolver_url_central(identidad)
    nombre_usuario, rol_usuario = _extraer_datos_usuario(usuario)

    snapshot = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "servidor": identidad,
        "salud_actual": inventario,
        "sistema_operativo": platform.platform(),
        "diagnostico_navegador": payload.diagnostico_cliente or {},
    }

    try:
        enviar_paquete_firmado(
            "/api/v1/nodes/register",
            construir_payload_registro(identidad, inventario),
            url_base=url_central,
        )
        respuesta = enviar_paquete_firmado(
            "/api/v1/tickets/incoming",
            {
                "server_uuid": identidad["server_uuid"],
                "usuario_reporta": nombre_usuario,
                "rol_usuario": rol_usuario,
                "modulo": payload.modulo,
                "prioridad": payload.prioridad,
                "descripcion": payload.descripcion,
                "snapshot_logs": snapshot,
            },
            url_base=url_central,
        )
        return {
            "status": "ok",
            "codigo_ticket": respuesta.get("codigo_ticket"),
            "mensaje": "Llamada enviada a la Central de Monitoreo MI_PACS.",
        }
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudo contactar la Central NOC en {url_central}: {str(e)}",
        )


@router.get("/mis-tickets")
def listar_mis_tickets_clinica(usuario=Depends(obtener_usuario_actual)):
    identidad = obtener_o_crear_identidad()
    url_central = resolver_url_central(identidad)
    try:
        tickets = solicitar_central_firmado(
            "GET",
            "/api/v1/node/tickets",
            query_params={"server_uuid": identidad["server_uuid"]},
            url_base=url_central,
        )
        return {
            "server_uuid": identidad["server_uuid"],
            "cliente_nombre": identidad["cliente_nombre"],
            "tickets": tickets if isinstance(tickets, list) else [],
        }
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudieron consultar los tickets en Central NOC: {str(e)}",
        )


@router.get("/mis-tickets/{codigo_ticket}/mensajes")
def obtener_chat_publico_ticket(codigo_ticket: str, usuario=Depends(obtener_usuario_actual)):
    identidad = obtener_o_crear_identidad()
    url_central = resolver_url_central(identidad)
    try:
        return solicitar_central_firmado(
            "GET",
            f"/api/v1/node/tickets/{urllib.parse.quote(codigo_ticket)}/messages",
            query_params={"server_uuid": identidad["server_uuid"]},
            url_base=url_central,
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudieron cargar los mensajes del ticket: {str(e)}",
        )


@router.post("/mis-tickets/{codigo_ticket}/mensajes")
def enviar_mensaje_chat_clinica(
    codigo_ticket: str,
    payload: MensajeChatHospitalIn,
    usuario=Depends(obtener_usuario_actual),
):
    texto = (payload.mensaje or "").strip()
    if not texto:
        raise HTTPException(status_code=400, detail="El mensaje no puede estar vacío.")

    identidad = obtener_o_crear_identidad()
    url_central = resolver_url_central(identidad)
    nombre_usuario, rol_usuario = _extraer_datos_usuario(usuario)

    try:
        return solicitar_central_firmado(
            "POST",
            f"/api/v1/node/tickets/{urllib.parse.quote(codigo_ticket)}/messages",
            payload={
                "server_uuid": identidad["server_uuid"],
                "autor_nombre": nombre_usuario,
                "autor_rol": rol_usuario,
                "mensaje": texto,
            },
            url_base=url_central,
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudo enviar el mensaje a Central NOC: {str(e)}",
        )


@router.post("/remoto/autorizar")
def autorizar_escritorio_remoto_clinica(
    payload: AutorizarRemotoIn,
    usuario=Depends(obtener_usuario_actual),
):
    identidad = obtener_o_crear_identidad()
    url_central = resolver_url_central(identidad)
    nombre_usuario, _ = _extraer_datos_usuario(usuario)

    try:
        resp = solicitar_central_firmado(
            "POST",
            "/api/v1/node/remote/authorize",
            payload={
                "server_uuid": identidad["server_uuid"],
                "codigo_ticket": payload.codigo_ticket.strip(),
                "autor_nombre": nombre_usuario,
            },
            url_base=url_central,
        )
        session_id = resp.get("session_id", "")
        ws_url = _construir_ws_webrtc_firmado(url_central, session_id, identidad["server_uuid"])
        return {
            "status": "authorized",
            "session_id": session_id,
            "pin": resp.get("pin"),
            "expira_en_segundos": resp.get("expira_en_segundos", 300),
            "ice_servers": resp.get("ice_servers", []),
            "ws_url": ws_url,
        }
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"No se pudo autorizar la sesión remota en Central NOC: {str(e)}",
        )


@router.post("/remoto/{session_id}/revocar")
def revocar_escritorio_remoto_clinica(
    session_id: str,
    usuario=Depends(obtener_usuario_actual),
):
    identidad = obtener_o_crear_identidad()
    url_central = resolver_url_central(identidad)
    try:
        return solicitar_central_firmado(
            "POST",
            f"/api/v1/node/remote/sessions/{urllib.parse.quote(session_id)}/revoke",
            payload={},
            url_base=url_central,
        )
    except Exception:
        return {"status": "revoked_local"}
