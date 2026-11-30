import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./BotonSoporteNOC.css";

const isLocalhost =
  window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1";

const API_BASE = isLocalhost
  ? "http://localhost:8000"
  : import.meta.env.VITE_API_URL || window.API_URL || window.location.origin;

function traducirEstado(estado, isEn) {
  const mapa = {
    ABIERTO: isEn ? "OPEN" : "ABIERTO",
    ASIGNADO: isEn ? "ASSIGNED" : "ASIGNADO",
    EN_PROCESO: isEn ? "IN PROGRESS" : "EN PROCESO",
    ESPERANDO_CLINICA: isEn ? "WAITING CLINIC" : "ESPERANDO RESPUESTA",
    RESUELTO: isEn ? "RESOLVED" : "RESUELTO",
  };
  return mapa[estado] || estado;
}

function sanitizarSdpClienteDlp(sdp) {
  const lineas = [];
  let saltandoApp = false;
  for (const linea of String(sdp || "").split(/\r?\n/)) {
    if (linea.startsWith("m=application")) {
      saltandoApp = true;
      continue;
    }
    if (linea.startsWith("m=") && !linea.startsWith("m=application")) {
      saltandoApp = false;
    }
    if (!saltandoApp && linea.length > 0) {
      lineas.push(linea);
    }
  }
  return lineas.join("\r\n") + "\r\n";
}

export default function BotonSoporteNOC() {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || localStorage.getItem("i18nextLng") || "es")
    .toLowerCase()
    .startsWith("en");

  const [abierto, setAbierto] = useState(false);
  const [vista, setVista] = useState("nuevo");
  const [modulo, setModulo] = useState("VISOR_MPR3D");
  const [prioridad, setPrioridad] = useState("ALTA");
  const [descripcion, setDescripcion] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);

  const [tickets, setTickets] = useState([]);
  const [cargandoTickets, setCargandoTickets] = useState(false);
  const [ticketActivo, setTicketActivo] = useState(null);
  const [detalleChat, setDetalleChat] = useState({
    estado: "",
    tecnico_asignado: "",
    mensajes: [],
  });
  const [nuevoMensajeChat, setNuevoMensajeChat] = useState("");
  const [enviandoChat, setEnviandoChat] = useState(false);
  const [errorChat, setErrorChat] = useState("");
  const [tieneRespuestaNueva, setTieneRespuestaNueva] = useState(false);
  const [toastRespuesta, setToastRespuesta] = useState(null);

  const [remotoEstado, setRemotoEstado] = useState("IDLE");
  const [remotoSesion, setRemotoSesion] = useState(null);
  const [remotoSegundosRestantes, setRemotoSegundosRestantes] = useState(300);
  const [remotoError, setRemotoError] = useState("");
  const [pinCopiado, setPinCopiado] = useState(false);
  const [permitirControlInput, setPermitirControlInput] = useState(true);
  const [cursorRemotoNoc, setCursorRemotoNoc] = useState(null);
  const [remoteSelectMenu, setRemoteSelectMenu] = useState(null);

  const chatEndRef = useRef(null);
  const localStreamRef = useRef(null);
  const pcHostRef = useRef(null);
  const wsHostRef = useRef(null);
  const sesionIdRef = useRef(null);
  const permitirInputRef = useRef(true);
  const ultimoElementoFocoRef = useRef(null);
  const activeDragTargetRef = useRef(null);
  const activeButtonsMaskRef = useRef(0);
  const lastCoordsRef = useRef({ x: 0, y: 0 });
  const displaySurfaceRef = useRef("browser");
  const streamResolutionRef = useRef({ width: 0, height: 0 });

  useEffect(() => {
    permitirInputRef.current = permitirControlInput;
  }, [permitirControlInput]);

  const getToken = () => {
    const rawToken =
      localStorage.getItem("access_token") || localStorage.getItem("token") || "";
    return rawToken.replace(/['"]+/g, "").trim();
  };

  // =========================================================
  // EJECUTOR DE CONTROL REMOTO CON CALIBRACIÓN EXACTA DE VENTANA
  // =========================================================
  const despacharPunteroYMouse = (target, pointerTypeName, mouseTypeName, baseInit, propagarGlobal = false) => {
    if (!target) return;
    const pointerInit = {
      ...baseInit,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      width: 1,
      height: 1,
      pressure: baseInit.buttons > 0 ? 0.5 : 0,
    };

    try {
      target.dispatchEvent(new PointerEvent(pointerTypeName, pointerInit));
    } catch (e) {}

    try {
      target.dispatchEvent(new MouseEvent(mouseTypeName, baseInit));
    } catch (e) {}

    if (propagarGlobal) {
      try {
        document.dispatchEvent(new PointerEvent(pointerTypeName, pointerInit));
        window.dispatchEvent(new PointerEvent(pointerTypeName, pointerInit));
        document.dispatchEvent(new MouseEvent(mouseTypeName, baseInit));
        window.dispatchEvent(new MouseEvent(mouseTypeName, baseInit));
      } catch (e) {}
    }
  };

  const aplicarOpcionSelectRemoto = (selectEl, nuevoValor) => {
    if (!selectEl) return;
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      "value"
    )?.set;
    if (nativeSetter) {
      nativeSetter.call(selectEl, nuevoValor);
    } else {
      selectEl.value = nuevoValor;
    }
    selectEl.dispatchEvent(new Event("input", { bubbles: true }));
    selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    setRemoteSelectMenu(null);
  };

  const ejecutarControlRemotoEntrante = (ev) => {
    if (!permitirInputRef.current) return;

    const nx = Number(ev.nx);
    const ny = Number(ev.ny);
    const tieneCoords =
      !Number.isNaN(nx) && !Number.isNaN(ny) && nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1;

    if (tieneCoords) {
      let cx = Math.round(nx * window.innerWidth);
      let cy = Math.round(ny * window.innerHeight);

      const surface = displaySurfaceRef.current;
      const trackW = streamResolutionRef.current.width;
      const trackH = streamResolutionRef.current.height;

      const esSoloViewport =
        surface === "browser" ||
        (trackW > 0 &&
          Math.abs(trackW - window.innerWidth) <= 6 &&
          Math.abs(trackH - window.innerHeight) <= 6);

      if (!esSoloViewport) {
        const borderX = Math.max(0, Math.round((window.outerWidth - window.innerWidth) / 2));
        const borderBottom = Math.min(10, borderX);
        const chromeTop = Math.max(0, window.outerHeight - window.innerHeight - borderBottom);

        if (surface === "monitor" && window.screen?.width && window.screen?.height) {
          const screenX = nx * window.screen.width;
          const screenY = ny * window.screen.height;
          cx = Math.round(screenX - (window.screenX + borderX));
          cy = Math.round(screenY - (window.screenY + chromeTop));
        } else {
          const winW = trackW || window.outerWidth;
          const winH = trackH || window.outerHeight;
          cx = Math.round(nx * winW - borderX);
          cy = Math.round(ny * winH - chromeTop);
        }
      }

      cx = Math.max(0, Math.min(window.innerWidth - 1, cx));
      cy = Math.max(0, Math.min(window.innerHeight - 1, cy));

      const movementX = cx - lastCoordsRef.current.x;
      const movementY = cy - lastCoordsRef.current.y;
      lastCoordsRef.current = { x: cx, y: cy };
      setCursorRemotoNoc({ x: cx, y: cy });

      const underCursor = document.elementFromPoint(cx, cy);
      const targetEl = activeDragTargetRef.current || underCursor;

      if (targetEl) {
        const btn = Number(ev.button ?? 0);
        const maskDesdeBoton = btn === 0 ? 1 : btn === 2 ? 2 : btn === 1 ? 4 : 1;

        if (ev.kind === "mousemove") {
          const buttonsActivos =
            typeof ev.buttons === "number" && ev.buttons > 0
              ? ev.buttons
              : activeButtonsMaskRef.current;

          despacharPunteroYMouse(
            targetEl,
            "pointermove",
            "mousemove",
            {
              bubbles: true,
              cancelable: true,
              composed: true,
              view: window,
              clientX: cx,
              clientY: cy,
              screenX: cx,
              screenY: cy,
              movementX,
              movementY,
              button: btn,
              buttons: buttonsActivos,
            },
            buttonsActivos > 0
          );
        } else if (ev.kind === "mousedown") {
          activeDragTargetRef.current = underCursor || targetEl;
          activeButtonsMaskRef.current = maskDesdeBoton;
          ultimoElementoFocoRef.current = activeDragTargetRef.current;
          if (typeof activeDragTargetRef.current.focus === "function") {
            activeDragTargetRef.current.focus();
          }

          const downInit = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: cx,
            clientY: cy,
            screenX: cx,
            screenY: cy,
            button: btn,
            buttons: maskDesdeBoton,
            which: btn + 1,
          };
          despacharPunteroYMouse(activeDragTargetRef.current, "pointerover", "mouseover", downInit, false);
          despacharPunteroYMouse(activeDragTargetRef.current, "pointerdown", "mousedown", downInit, false);
        } else if (ev.kind === "mouseup") {
          const releaseTarget = activeDragTargetRef.current || targetEl;
          const upInit = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: cx,
            clientY: cy,
            screenX: cx,
            screenY: cy,
            button: btn,
            buttons: 0,
            which: btn + 1,
          };
          despacharPunteroYMouse(releaseTarget, "pointerup", "mouseup", upInit, true);

          if (btn === 0) {
            const selectEl =
              releaseTarget.tagName === "SELECT"
                ? releaseTarget
                : releaseTarget.closest?.("select");

            if (selectEl) {
              const rect = selectEl.getBoundingClientRect();
              setRemoteSelectMenu({
                selectEl,
                selectedValue: selectEl.value,
                options: Array.from(selectEl.options).map((o) => ({
                  value: o.value,
                  label: o.textContent || o.label || o.value,
                })),
                rect: {
                  left: Math.max(8, Math.min(window.innerWidth - 230, rect.left)),
                  top: Math.min(window.innerHeight - 190, rect.bottom + 4),
                  width: Math.max(190, rect.width),
                },
              });
            } else {
              if (!releaseTarget.closest?.("[data-noc-select-popup]")) {
                setRemoteSelectMenu(null);
              }
              if (releaseTarget.tagName !== "CANVAS" && typeof releaseTarget.click === "function") {
                releaseTarget.click();
              }
            }
          }

          activeDragTargetRef.current = null;
          activeButtonsMaskRef.current = 0;
        } else if (ev.kind === "dblclick") {
          try {
            targetEl.dispatchEvent(
              new MouseEvent("dblclick", {
                bubbles: true,
                cancelable: true,
                composed: true,
                view: window,
                clientX: cx,
                clientY: cy,
                button: 0,
                buttons: 0,
              })
            );
          } catch (e) {}
        } else if (ev.kind === "wheel") {
          const wheelTarget = underCursor || targetEl;
          wheelTarget.dispatchEvent(
            new WheelEvent("wheel", {
              bubbles: true,
              cancelable: true,
              composed: true,
              view: window,
              clientX: cx,
              clientY: cy,
              deltaX: Number(ev.deltaX || 0),
              deltaY: Number(ev.deltaY || 0),
              deltaMode: 0,
            })
          );
        }
      }
    }

    if (ev.kind === "keydown" || ev.kind === "keyup") {
      if (ev.kind === "keydown" && ev.key === "Escape") {
        setRemoteSelectMenu(null);
      }
      const activeEl = document.activeElement || ultimoElementoFocoRef.current || document.body;
      if (activeEl) {
        activeEl.dispatchEvent(
          new KeyboardEvent(ev.kind, {
            bubbles: true,
            cancelable: true,
            composed: true,
            key: ev.key || "",
            code: ev.code || "",
            ctrlKey: Boolean(ev.ctrlKey),
            shiftKey: Boolean(ev.shiftKey),
            altKey: Boolean(ev.altKey),
          })
        );
        if (
          ev.kind === "keydown" &&
          ev.key &&
          ev.key.length === 1 &&
          !ev.ctrlKey &&
          !ev.altKey &&
          (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")
        ) {
          const proto =
            activeEl.tagName === "TEXTAREA"
              ? window.HTMLTextAreaElement.prototype
              : window.HTMLInputElement.prototype;
          const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          const nextVal = (activeEl.value || "") + ev.key;
          if (nativeSetter) {
            nativeSetter.call(activeEl, nextVal);
          } else {
            activeEl.value = nextVal;
          }
          activeEl.dispatchEvent(new Event("input", { bubbles: true }));
        } else if (
          ev.kind === "keydown" &&
          ev.key === "Backspace" &&
          (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")
        ) {
          const proto =
            activeEl.tagName === "TEXTAREA"
              ? window.HTMLTextAreaElement.prototype
              : window.HTMLInputElement.prototype;
          const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          const nextVal = String(activeEl.value || "").slice(0, -1);
          if (nativeSetter) {
            nativeSetter.call(activeEl, nextVal);
          } else {
            activeEl.value = nextVal;
          }
          activeEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }

    if (displaySurfaceRef.current === "monitor") {
      fetch("http://127.0.0.1:9876/inject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ev),
      }).catch(() => {});
    }
  };

  const marcarMensajesLeidos = (mensajesLista) => {
    if (!Array.isArray(mensajesLista) || mensajesLista.length === 0) return;
    const maxId = Math.max(...mensajesLista.map((m) => Number(m.id || 0)));
    const prevMax = Number(localStorage.getItem("mipacs_noc_last_msg_id") || 0);
    if (maxId > prevMax) {
      localStorage.setItem("mipacs_noc_last_msg_id", String(maxId));
    }
    setTieneRespuestaNueva(false);
    setToastRespuesta(null);
  };

  const recolectarDiagnosticoCliente = () => {
    let gpuInfo = "N/A";
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2");
      if (gl) {
        const max3d = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
        const renderer = gl.getParameter(gl.RENDERER);
        gpuInfo = `WebGL2 OK | MAX_3D_TEX=${max3d} | ${renderer}`;
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } else {
        gpuInfo = "WebGL2 DISABLED";
      }
    } catch (e) {}

    return {
      url: window.location.href,
      idioma: isEn ? "en" : "es",
      userAgent: navigator.userAgent,
      resolucion: `${window.innerWidth}x${window.innerHeight}`,
      sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
      gpu: gpuInfo,
    };
  };

  const cargarTickets = async (seleccionarCodigo = null, silencioso = false) => {
    if (!silencioso) {
      setCargandoTickets(true);
      setErrorChat("");
    }
    try {
      const token = getToken();
      if (!token) return [];
      const res = await fetch(`${API_BASE}/api/noc/mis-tickets`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        if (!silencioso) throw new Error(data.detail || "Error cargando tickets");
        return [];
      }
      const lista = data.tickets || [];
      setTickets(lista);

      if (seleccionarCodigo) {
        setTicketActivo(seleccionarCodigo);
      } else if (!ticketActivo && lista.length > 0) {
        setTicketActivo(lista[0].codigo_ticket);
      }
      return lista;
    } catch (err) {
      if (!silencioso) setErrorChat(err.message);
      return [];
    } finally {
      if (!silencioso) setCargandoTickets(false);
    }
  };

  const cargarHiloChat = async (codigo, marcarLeido = true) => {
    if (!codigo) return;
    try {
      const token = getToken();
      if (!token) return;
      const res = await fetch(
        `${API_BASE}/api/noc/mis-tickets/${encodeURIComponent(codigo)}/mensajes`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json();
      if (!res.ok) return;
      const msgs = data.mensajes || [];
      setDetalleChat({
        estado: data.estado || "",
        tecnico_asignado: data.tecnico_asignado || "",
        mensajes: msgs,
      });

      if (marcarLeido && abierto && vista === "chat") {
        marcarMensajesLeidos(msgs);
      } else {
        const ultimoNoc = [...msgs].reverse().find((m) => m.origen === "CENTRAL_NOC");
        const vistoId = Number(localStorage.getItem("mipacs_noc_last_msg_id") || 0);
        if (ultimoNoc && Number(ultimoNoc.id || 0) > vistoId) {
          setTieneRespuestaNueva(true);
          setToastRespuesta({
            codigo_ticket: codigo,
            autor: ultimoNoc.autor_nombre || "Soporte NOC",
            mensaje: ultimoNoc.mensaje,
          });
        }
      }
    } catch (e) {}
  };

  useEffect(() => {
    const vigilarRespuestasNoc = async () => {
      const lista = await cargarTickets(null, true);
      const activo = lista.find((t) => t.estado !== "RESUELTO") || lista[0];
      if (activo?.codigo_ticket) {
        await cargarHiloChat(activo.codigo_ticket, abierto && vista === "chat");
      }
    };
    vigilarRespuestasNoc();
    const bgTimer = setInterval(vigilarRespuestasNoc, 6000);
    return () => clearInterval(bgTimer);
  }, [abierto, vista]);

  useEffect(() => {
    if (!abierto) return;
    cargarTickets();
  }, [abierto]);

  useEffect(() => {
    if (!abierto || vista !== "chat" || !ticketActivo) return;
    cargarHiloChat(ticketActivo, true);
    const timer = setInterval(() => {
      cargarHiloChat(ticketActivo, true);
    }, 4000);
    return () => clearInterval(timer);
  }, [abierto, vista, ticketActivo]);

  useEffect(() => {
    if (chatEndRef.current) {
      chatEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [detalleChat.mensajes.length]);

  useEffect(() => {
    if (remotoEstado !== "WAITING_PIN") return;
    const interval = setInterval(() => {
      setRemotoSegundosRestantes((prev) => {
        if (prev <= 1) {
          revocarSesionRemota();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [remotoEstado]);

  const limpiarRecursosWebRTC = () => {
    try {
      if (wsHostRef.current) {
        wsHostRef.current.send(JSON.stringify({ type: "hangup" }));
        wsHostRef.current.close();
      }
    } catch (e) {}
    wsHostRef.current = null;

    if (pcHostRef.current) {
      pcHostRef.current.close();
      pcHostRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((tr) => tr.stop());
      localStreamRef.current = null;
    }
    activeDragTargetRef.current = null;
    activeButtonsMaskRef.current = 0;
    setCursorRemotoNoc(null);
    setRemoteSelectMenu(null);
  };

  const revocarSesionRemota = async () => {
    const sid = sesionIdRef.current;
    sesionIdRef.current = null;
    limpiarRecursosWebRTC();
    setRemotoEstado("IDLE");
    setRemotoSesion(null);
    if (sid) {
      try {
        await fetch(`${API_BASE}/api/noc/remoto/${encodeURIComponent(sid)}/revocar`, {
          method: "POST",
          headers: { Authorization: `Bearer ${getToken()}` },
        });
      } catch (e) {}
    }
  };

  useEffect(() => {
    return () => {
      if (sesionIdRef.current) {
        revocarSesionRemota();
      }
    };
  }, []);

  const iniciarCompartirPantallaRemota = async (codigoDirecto = null) => {
    const codigoObjetivo = codigoDirecto || ticketActivo || tickets[0]?.codigo_ticket;
    if (!codigoObjetivo) {
      setRemotoError(
        isEn
          ? "Please create or select an active support ticket first."
          : "Primero crea o selecciona un ticket de soporte activo."
      );
      return;
    }

    setTicketActivo(codigoObjetivo);
    setVista("remoto");
    setRemotoError("");
    setRemotoEstado("AUTHORIZING");

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24, max: 30 } },
        audio: false,
      });
      localStreamRef.current = stream;

      const videoTrack = stream.getVideoTracks()[0];
      const settings = videoTrack?.getSettings?.() || {};
      displaySurfaceRef.current = settings.displaySurface || "browser";
      streamResolutionRef.current = {
        width: Number(settings.width || 0),
        height: Number(settings.height || 0),
      };

      const res = await fetch(`${API_BASE}/api/noc/remoto/autorizar`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({ codigo_ticket: codigoObjetivo }),
      });
      const authData = await res.json();
      if (!res.ok) {
        throw new Error(authData.detail || "No se pudo autorizar la sesión remota");
      }

      sesionIdRef.current = authData.session_id;
      setPermitirControlInput(true);
      setRemotoSesion({
        session_id: authData.session_id,
        pin: authData.pin,
        ticket: codigoObjetivo,
      });
      setRemotoSegundosRestantes(authData.expira_en_segundos || 300);
      setRemotoEstado("WAITING_PIN");

      if (videoTrack) {
        videoTrack.onended = () => {
          revocarSesionRemota();
        };
      }

      const pc = new RTCPeerConnection({ iceServers: authData.ice_servers || [] });
      pcHostRef.current = pc;
      stream.getTracks().forEach((track) => {
        pc.addTrack(track, stream);
      });

      const ws = new WebSocket(authData.ws_url);
      wsHostRef.current = ws;

      const enviarOfertaWebRTC = async () => {
        if (!pcHostRef.current || !wsHostRef.current || wsHostRef.current.readyState !== WebSocket.OPEN) {
          return;
        }
        const offer = await pcHostRef.current.createOffer({
          offerToReceiveVideo: false,
          offerToReceiveAudio: false,
        });
        const sdpSeguro = sanitizarSdpClienteDlp(offer.sdp);
        await pcHostRef.current.setLocalDescription({ type: "offer", sdp: sdpSeguro });
        wsHostRef.current.send(JSON.stringify({ type: "offer", sdp: sdpSeguro }));
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ice-candidate", candidate: ev.candidate }));
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") {
          setRemotoEstado("CONNECTED");
          setAbierto(false);
        } else if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
          revocarSesionRemota();
        }
      };

      ws.onopen = async () => {
        try {
          await enviarOfertaWebRTC();
        } catch (e) {}
      };

      ws.onmessage = async (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === "peer_joined" && msg.role === "viewer") {
          await enviarOfertaWebRTC();
        } else if (msg.type === "answer" && msg.sdp) {
          const sdpResp = sanitizarSdpClienteDlp(msg.sdp);
          await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: sdpResp }));
          setRemotoEstado("CONNECTED");
          setAbierto(false);
        } else if (msg.type === "ice-candidate" && msg.candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
        } else if (msg.type === "remote-input") {
          ejecutarControlRemotoEntrante(msg);
        } else if (msg.type === "session_terminated" || msg.type === "hangup") {
          revocarSesionRemota();
        }
      };

      ws.onclose = () => {
        if (sesionIdRef.current) {
          revocarSesionRemota();
        }
      };
    } catch (err) {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      localStreamRef.current = null;
      setRemotoEstado("ERROR");
      setRemotoError(
        err?.name === "NotAllowedError"
          ? isEn
            ? "Screen sharing permission was cancelled by user."
            : "El permiso para compartir pantalla fue cancelado por el usuario."
          : err.message
      );
    }
  };

  const copiarPin = async () => {
    if (!remotoSesion?.pin) return;
    try {
      await navigator.clipboard.writeText(remotoSesion.pin);
      setPinCopiado(true);
      setTimeout(() => setPinCopiado(false), 2200);
    } catch (e) {}
  };

  const enviarLlamada = async (e) => {
    e.preventDefault();
    if (!descripcion.trim()) return;

    setEnviando(true);
    setResultado(null);

    try {
      const res = await fetch(`${API_BASE}/api/noc/solicitar-soporte`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          modulo,
          prioridad,
          descripcion,
          diagnostico_cliente: recolectarDiagnosticoCliente(),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error enviando solicitud");

      setResultado({ ok: true, codigo: data.codigo_ticket });
      setDescripcion("");
      await cargarTickets(data.codigo_ticket);
      setVista("chat");
    } catch (err) {
      setResultado({ ok: false, error: err.message });
    } finally {
      setEnviando(false);
    }
  };

  const enviarRespuestaChat = async (e) => {
    e.preventDefault();
    if (!nuevoMensajeChat.trim() || !ticketActivo) return;
    setEnviandoChat(true);
    setErrorChat("");
    try {
      const res = await fetch(
        `${API_BASE}/api/noc/mis-tickets/${encodeURIComponent(ticketActivo)}/mensajes`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({ mensaje: nuevoMensajeChat.trim() }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error enviando mensaje");
      setNuevoMensajeChat("");
      await cargarHiloChat(ticketActivo, true);
    } catch (err) {
      setErrorChat(err.message);
    } finally {
      setEnviandoChat(false);
    }
  };

  const ticketsActivosCount = tickets.filter((t) => t.estado !== "RESUELTO").length;
  const sesionRemotaActiva = remotoEstado === "WAITING_PIN" || remotoEstado === "CONNECTED";

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setResultado(null);
          setErrorChat("");
          if (sesionRemotaActiva) {
            setVista("remoto");
          } else if (tieneRespuestaNueva) {
            setVista("chat");
          }
          setAbierto(true);
        }}
        className={`noc-support-trigger ${tieneRespuestaNueva || sesionRemotaActiva ? "has-unread" : ""}`}
        title={isEn ? "Call MI_PACS Remote Help Desk" : "Llamar a Mesa de Ayuda MI_PACS"}
      >
        <span>{sesionRemotaActiva ? "🖥️" : tieneRespuestaNueva ? "🔔" : "🎧"}</span>
        <span>{isEn ? "Help Desk" : "Mesa de Ayuda"}</span>
        {sesionRemotaActiva ? (
          <span className="noc-unread-pill" style={{ color: "#ef4444", borderColor: "#ef4444" }}>
            {isEn ? "SCREEN LIVE" : "PANTALLA EN VIVO"}
          </span>
        ) : (
          tieneRespuestaNueva && (
            <span className="noc-unread-pill">{isEn ? "NEW REPLY" : "RESPUESTA"}</span>
          )
        )}
      </button>

      {/* MENÚ DESPLEGABLE INTERACTIVO PARA SELECTORES REMOTOS (<select>) */}
      {sesionRemotaActiva && remoteSelectMenu && (
        <div
          data-noc-select-popup="true"
          style={{
            position: "fixed",
            left: `${remoteSelectMenu.rect.left}px`,
            top: `${remoteSelectMenu.rect.top}px`,
            minWidth: `${remoteSelectMenu.rect.width}px`,
            zIndex: 999998,
            background: "#0d111a",
            border: "1px solid #fbbf24",
            borderRadius: "8px",
            padding: "4px",
            boxShadow: "0 12px 28px rgba(0, 0, 0, 0.92)",
            maxHeight: "220px",
            overflowY: "auto",
          }}
        >
          {remoteSelectMenu.options.map((opt) => {
            const seleccionado = opt.value === remoteSelectMenu.selectedValue;
            return (
              <div
                key={opt.value}
                data-noc-select-popup="true"
                onClick={() => aplicarOpcionSelectRemoto(remoteSelectMenu.selectEl, opt.value)}
                style={{
                  padding: "7px 11px",
                  fontSize: "12.5px",
                  fontWeight: seleccionado ? 800 : 500,
                  color: seleccionado ? "#050608" : "#f8fafc",
                  background: seleccionado ? "#fbbf24" : "transparent",
                  borderRadius: "5px",
                  cursor: "pointer",
                }}
              >
                {opt.label}
              </div>
            );
          })}
        </div>
      )}

      {/* PUNTERO LÁSER VISUAL DEL INGENIERO NOC EN TIEMPO REAL */}
      {sesionRemotaActiva && cursorRemotoNoc && permitirControlInput && (
        <div
          style={{
            position: "fixed",
            left: `${cursorRemotoNoc.x}px`,
            top: `${cursorRemotoNoc.y}px`,
            zIndex: 999999,
            pointerEvents: "none",
            transform: "translate(-7px, -7px)",
          }}
        >
          <div
            style={{
              width: "16px",
              height: "16px",
              borderRadius: "50%",
              background: "rgba(251, 191, 36, 0.35)",
              border: "2px solid #fbbf24",
              boxShadow: "0 0 12px #fbbf24",
            }}
          />
          <span
            style={{
              display: "inline-block",
              marginTop: "2px",
              background: "#050608",
              color: "#fbbf24",
              border: "1px solid #fbbf24",
              borderRadius: "4px",
              padding: "1px 6px",
              fontSize: "10px",
              fontWeight: 800,
              whiteSpace: "nowrap",
            }}
          >
            🛰️ NOC Support
          </span>
        </div>
      )}

      {sesionRemotaActiva && (
        <div className="noc-remote-floating-guard">
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <span className="noc-live-dot">●</span>
            <strong style={{ color: "#fbbf24", fontSize: "12.5px" }}>
              {remotoEstado === "CONNECTED"
                ? isEn
                  ? `NOC Engineer Connected (${remotoSesion?.ticket})`
                  : `Ingeniero NOC Conectado (${remotoSesion?.ticket})`
                : isEn
                  ? `Remote PIN Ready: ${remotoSesion?.pin} (${Math.floor(remotoSegundosRestantes / 60)}:${String(remotoSegundosRestantes % 60).padStart(2, "0")})`
                  : `PIN Remoto Listo: ${remotoSesion?.pin} (${Math.floor(remotoSegundosRestantes / 60)}:${String(remotoSegundosRestantes % 60).padStart(2, "0")})`}
            </strong>
          </div>

          <button
            type="button"
            onClick={() => setPermitirControlInput((p) => !p)}
            className="noc-support-btn-cancel"
            style={{ padding: "5px 10px", fontSize: "11px" }}
          >
            {permitirControlInput
              ? isEn ? "🖱️ Mouse/Keys: ALLOWED" : "🖱️ Control: PERMITIDO"
              : isEn ? "🔒 View Only" : "🔒 Solo Vista"}
          </button>

          <button
            type="button"
            onClick={revocarSesionRemota}
            className="noc-kill-switch-btn"
          >
            ⏹ {isEn ? "STOP SHARING NOW" : "CORTE INMEDIATO"}
          </button>
        </div>
      )}

      {toastRespuesta && !abierto && (
        <div
          style={{
            position: "fixed",
            bottom: sesionRemotaActiva ? "78px" : "20px",
            right: "20px",
            zIndex: 99999,
            background: "linear-gradient(160deg, #131823 0%, #090c12 100%)",
            border: "1px solid #fbbf24",
            borderRadius: "10px",
            padding: "13px 16px",
            maxWidth: "340px",
            color: "#ffffff",
            boxShadow: "0 14px 34px rgba(0, 0, 0, 0.88)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "5px" }}>
            <strong style={{ color: "#fbbf24", fontSize: "12px" }}>
              🛰️ {toastRespuesta.autor} ({toastRespuesta.codigo_ticket})
            </strong>
            <button
              type="button"
              onClick={() => setToastRespuesta(null)}
              style={{ background: "transparent", border: "none", color: "#94a3b8", cursor: "pointer" }}
            >
              ✕
            </button>
          </div>
          <div style={{ fontSize: "12.5px", color: "#e2e8f0", marginBottom: "10px", lineHeight: 1.4 }}>
            “{toastRespuesta.mensaje}”
          </div>
          <button
            type="button"
            onClick={() => {
              setTicketActivo(toastRespuesta.codigo_ticket);
              setVista("chat");
              setAbierto(true);
            }}
            className="noc-support-btn-send"
            style={{ width: "100%" }}
          >
            💬 {isEn ? "Open Chat & Reply" : "Abrir Chat y Responder"}
          </button>
        </div>
      )}

      {abierto && (
        <div className="noc-support-backdrop" onClick={() => setAbierto(false)}>
          <div
            className={`noc-support-modal ${vista === "chat" ? "noc-support-modal-wide" : ""}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="noc-support-header">
              <span className="noc-support-title">
                🛰️ {isEn ? "MI_PACS Central — Remote Help Desk" : "Central MI_PACS — Soporte Remoto"}
              </span>
              <button
                type="button"
                onClick={() => setAbierto(false)}
                className="noc-support-close"
              >
                ✕
              </button>
            </div>

            <div className="noc-support-tabs">
              <button
                type="button"
                onClick={() => setVista("nuevo")}
                className={`noc-support-tab ${vista === "nuevo" ? "active" : ""}`}
              >
                ➕ {isEn ? "New Support Call" : "Nueva Llamada"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setVista("chat");
                  cargarTickets();
                }}
                className={`noc-support-tab ${vista === "chat" ? "active" : ""}`}
              >
                💬 {isEn ? "Live Chat" : "Chat en Vivo"} ({ticketsActivosCount})
              </button>
              <button
                type="button"
                onClick={() => {
                  setVista("remoto");
                  cargarTickets();
                }}
                className={`noc-support-tab ${vista === "remoto" ? "active" : ""}`}
              >
                🖥️ {isEn ? "Remote Screen" : "Asistencia Remota"}
              </button>
            </div>

            {vista === "nuevo" ? (
              <form onSubmit={enviarLlamada} className="noc-support-form">
                <div className="noc-support-grid">
                  <div>
                    <label className="noc-support-label">
                      {isEn ? "Affected Module" : "Módulo Afectado"}
                    </label>
                    <select
                      value={modulo}
                      onChange={(e) => setModulo(e.target.value)}
                      className="noc-support-input"
                    >
                      <option value="VISOR_MPR3D">Visor MPR 3D / 2D</option>
                      <option value="DICOM_SCP">Recepción Modalidades (DICOM)</option>
                      <option value="RIS_AGENDA">RIS / Agenda / Informes</option>
                      <option value="NAS_BACKUP">Almacenamiento NAS / Respaldos</option>
                      <option value="RED_TUNEL">Conectividad / Acceso Remoto</option>
                    </select>
                  </div>

                  <div>
                    <label className="noc-support-label">
                      {isEn ? "Urgency" : "Prioridad"}
                    </label>
                    <select
                      value={prioridad}
                      onChange={(e) => setPrioridad(e.target.value)}
                      className="noc-support-input"
                    >
                      <option value="MEDIA">{isEn ? "Medium" : "Media"}</option>
                      <option value="ALTA">{isEn ? "High" : "Alta"}</option>
                      <option value="CRITICA">{isEn ? "Critical (Emergency)" : "Crítica (Urgencia)"}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="noc-support-label">
                    {isEn ? "Describe the issue:" : "Describe la falla o solicitud:"}
                  </label>
                  <textarea
                    required
                    value={descripcion}
                    onChange={(e) => setDescripcion(e.target.value)}
                    placeholder={
                      isEn
                        ? "E.g., Chest CT volume takes too long to open in 3D..."
                        : "Ej. El estudio de tórax no carga en reconstrucción 3D..."
                    }
                    className="noc-support-input noc-support-textarea"
                  />
                </div>

                <div className="noc-support-note">
                  🛡️{" "}
                  {isEn
                    ? "System telemetry, NAS status, and WebGL diagnostics will be attached automatically."
                    : "Se adjuntará automáticamente el diagnóstico técnico del servidor, estado del NAS y GPU."}
                </div>

                {resultado?.ok && (
                  <div className="noc-support-success">
                    ✅ {isEn ? "Ticket registered at Central NOC:" : "Ticket registrado en la Central NOC:"}{" "}
                    <strong>{resultado.codigo}</strong>
                  </div>
                )}

                {resultado && !resultado.ok && (
                  <div className="noc-support-error">⚠️ {resultado.error}</div>
                )}

                <div className="noc-support-actions">
                  <button
                    type="button"
                    onClick={() => setAbierto(false)}
                    className="noc-support-btn-cancel"
                  >
                    {isEn ? "Close" : "Cerrar"}
                  </button>
                  <button
                    type="submit"
                    disabled={enviando}
                    className="noc-support-btn-send"
                  >
                    {enviando
                      ? isEn
                        ? "Sending..."
                        : "Enviando..."
                      : isEn
                        ? "Send Help Request"
                        : "Enviar Llamada a Central"}
                  </button>
                </div>
              </form>
            ) : vista === "chat" ? (
              <div className="noc-chat-workspace">
                <div className="noc-ticket-sidebar">
                  <div className="noc-ticket-sidebar-top">
                    <span>{isEn ? "Clinic Tickets" : "Tickets de la Sede"}</span>
                    <button
                      type="button"
                      onClick={() => cargarTickets(ticketActivo)}
                      className="noc-mini-refresh"
                      title={isEn ? "Refresh" : "Actualizar"}
                    >
                      ↻
                    </button>
                  </div>

                  {cargandoTickets && tickets.length === 0 ? (
                    <div className="noc-chat-placeholder">
                      {isEn ? "Loading..." : "Cargando..."}
                    </div>
                  ) : tickets.length === 0 ? (
                    <div className="noc-chat-placeholder">
                      {isEn ? "No tickets registered yet." : "Aún no hay tickets registrados."}
                    </div>
                  ) : (
                    <div className="noc-ticket-items">
                      {tickets.map((tk) => (
                        <button
                          key={tk.codigo_ticket}
                          type="button"
                          onClick={() => setTicketActivo(tk.codigo_ticket)}
                          className={`noc-ticket-item-btn ${
                            ticketActivo === tk.codigo_ticket ? "selected" : ""
                          }`}
                        >
                          <div className="noc-ticket-item-row">
                            <strong>{tk.codigo_ticket}</strong>
                            <span className={`noc-st-badge st-${tk.estado}`}>
                              {traducirEstado(tk.estado, isEn)}
                            </span>
                          </div>
                          <div className="noc-ticket-item-desc">{tk.descripcion}</div>
                          <div className="noc-ticket-item-tech">
                            👷 {tk.tecnico_asignado || (isEn ? "Awaiting engineer" : "En espera de técnico")}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="noc-chat-thread-box">
                  {!ticketActivo ? (
                    <div className="noc-chat-placeholder">
                      {isEn
                        ? "Select a ticket on the left to view live messages."
                        : "Selecciona un ticket a la izquierda para ver los mensajes."}
                    </div>
                  ) : (
                    <>
                      <div className="noc-chat-thread-header">
                        <div>
                          <strong style={{ color: "#fbbf24" }}>{ticketActivo}</strong>
                          <span style={{ marginLeft: "8px", fontSize: "11.5px", color: "#cbd5e1" }}>
                            👷{" "}
                            {detalleChat.tecnico_asignado ||
                              (isEn ? "NOC Support Team" : "Equipo de Soporte NOC")}
                          </span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                          <button
                            type="button"
                            onClick={() => iniciarCompartirPantallaRemota(ticketActivo)}
                            className="noc-share-inline-btn"
                            title={isEn ? "Authorize Remote Screen & Generate PIN" : "Autorizar Pantalla Remota y Generar PIN"}
                          >
                            🖥️ {isEn ? "Share Screen (PIN)" : "Compartir Pantalla"}
                          </button>
                          {detalleChat.estado && (
                            <span className={`noc-st-badge st-${detalleChat.estado}`}>
                              {traducirEstado(detalleChat.estado, isEn)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="noc-chat-feed">
                        {detalleChat.mensajes.length === 0 ? (
                          <div className="noc-chat-placeholder">
                            {isEn
                              ? "No messages in this thread yet. Write below to contact NOC."
                              : "Aún no hay mensajes en este hilo. Escribe abajo para comunicarte con el NOC."}
                          </div>
                        ) : (
                          detalleChat.mensajes.map((m) => {
                            const esSoporteNoc = m.origen === "CENTRAL_NOC";
                            return (
                              <div
                                key={m.id}
                                className={`noc-msg-bubble ${
                                  esSoporteNoc ? "from-noc" : "from-clinic"
                                }`}
                              >
                                <div className="noc-msg-header">
                                  <strong>
                                    {esSoporteNoc ? "🛰️ " : "🏥 "}
                                    {m.autor_nombre}
                                  </strong>
                                  <span>
                                    {m.creado_en
                                      ? new Date(m.creado_en).toLocaleTimeString()
                                      : ""}
                                  </span>
                                </div>
                                <div className="noc-msg-body">{m.mensaje}</div>
                              </div>
                            );
                          })
                        )}
                        <div ref={chatEndRef} />
                      </div>

                      {errorChat && (
                        <div className="noc-support-error" style={{ margin: "0 10px 8px" }}>
                          ⚠️ {errorChat}
                        </div>
                      )}

                      <form onSubmit={enviarRespuestaChat} className="noc-chat-compose">
                        <input
                          type="text"
                          value={nuevoMensajeChat}
                          onChange={(e) => setNuevoMensajeChat(e.target.value)}
                          placeholder={
                            isEn
                              ? "Reply to NOC engineer..."
                              : "Responder al ingeniero de soporte..."
                          }
                          className="noc-support-input"
                        />
                        <button
                          type="submit"
                          disabled={enviandoChat || !nuevoMensajeChat.trim()}
                          className="noc-support-btn-send"
                        >
                          {isEn ? "Send" : "Enviar"}
                        </button>
                      </form>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="noc-remote-panel">
                <div className="noc-support-note">
                  🛡️{" "}
                  {isEn
                    ? "Zero-Trust Remote Assistance: Encrypted DTLS-SRTP screen + mouse/keyboard control. File transfers and clipboard access are blocked, and you can stop sharing at any second."
                    : "Asistencia Remota Zero-Trust: Pantalla cifrada DTLS-SRTP con control de mouse/teclado. La transferencia de archivos y portapapeles están bloqueados y puedes cortar la sesión en cualquier segundo."}
                </div>

                {!sesionRemotaActiva ? (
                  <>
                    <div>
                      <label className="noc-support-label">
                        {isEn ? "Associated Support Ticket:" : "Ticket de Soporte Asociado:"}
                      </label>
                      <select
                        value={ticketActivo || ""}
                        onChange={(e) => setTicketActivo(e.target.value)}
                        className="noc-support-input"
                      >
                        {tickets.length === 0 && (
                          <option value="">
                            {isEn ? "-- Create a ticket first --" : "-- Crea un ticket primero --"}
                          </option>
                        )}
                        {tickets.map((tk) => (
                          <option key={tk.codigo_ticket} value={tk.codigo_ticket}>
                            {tk.codigo_ticket} — {tk.descripcion.slice(0, 55)}
                          </option>
                        ))}
                      </select>
                    </div>

                    {remotoError && <div className="noc-support-error">⚠️ {remotoError}</div>}

                    <div className="noc-support-actions" style={{ justifyContent: "space-between", marginTop: "8px" }}>
                      <button
                        type="button"
                        onClick={() => setAbierto(false)}
                        className="noc-support-btn-cancel"
                      >
                        {isEn ? "Close" : "Cerrar"}
                      </button>
                      <button
                        type="button"
                        onClick={() => iniciarCompartirPantallaRemota()}
                        disabled={remotoEstado === "AUTHORIZING" || tickets.length === 0}
                        className="noc-support-btn-send"
                      >
                        {remotoEstado === "AUTHORIZING"
                          ? isEn
                            ? "Requesting Permission..."
                            : "Solicitando Permiso..."
                          : isEn
                            ? "🖥️ Authorize & Generate 6-Digit PIN"
                            : "🖥️ Autorizar y Generar PIN de 6 Dígitos"}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="noc-pin-display-card">
                    <div style={{ fontSize: "12px", color: "#cbd5e1", fontWeight: 700 }}>
                      {remotoEstado === "CONNECTED"
                        ? isEn
                          ? "🟢 LIVE SESSION: NOC Engineer is connected"
                          : "🟢 SESIÓN EN VIVO: El ingeniero NOC está conectado"
                        : isEn
                          ? "🔑 Share this single-use 6-digit PIN with your NOC engineer:"
                          : "🔑 Dicta o envía este PIN de un solo uso al ingeniero NOC:"}
                    </div>

                    <div className="noc-pin-digits-row">
                      <span className="noc-pin-digits">{remotoSesion?.pin}</span>
                      <button type="button" onClick={copiarPin} className="noc-support-btn-cancel">
                        {pinCopiado
                          ? isEn ? "✅ Copied!" : "✅ ¡Copiado!"
                          : isEn ? "📋 Copy PIN" : "📋 Copiar PIN"}
                      </button>
                    </div>

                    <div style={{ fontSize: "11.5px", color: "#94a3b8" }}>
                      {isEn
                        ? `Session ${remotoSesion?.session_id} • Expires in ${Math.floor(remotoSegundosRestantes / 60)}:${String(remotoSegundosRestantes % 60).padStart(2, "0")}`
                        : `Sesión ${remotoSesion?.session_id} • Expira en ${Math.floor(remotoSegundosRestantes / 60)}:${String(remotoSegundosRestantes % 60).padStart(2, "0")}`}
                    </div>

                    <button
                      type="button"
                      onClick={revocarSesionRemota}
                      className="noc-kill-switch-btn"
                      style={{ width: "100%", marginTop: "8px", padding: "10px" }}
                    >
                      ⏹ {isEn ? "STOP SCREEN SHARING IMMEDIATELY" : "DETENER PANTALLA Y REVOCAR ACCESO"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
