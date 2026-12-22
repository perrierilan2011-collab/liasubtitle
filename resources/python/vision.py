#!/usr/bin/env python3
"""
Lia Subs — Vision IA locale (intégration des sous-titres à la vidéo).

Détecte et détoure les personnes (YOLO11n-seg ONNX, onnxruntime CPU) exécuté
dans le Python embarqué du runtime partagé.

Le masque brut du réseau est affiné avant utilisation :
  * NMS sur TOUS les candidats (pas seulement les 6 premiers) puis limite du
    nombre de personnes : aucune personne n'est écartée par les doublons
    d'une personne plus confiante ;
  * suivi temporel des personnes (appariement boîtes/masques IoU, confiance
    avec hystérésis, propagation par flot optique quand une détection manque) ;
  * accumulation temporelle compensée en mouvement (flot optique DIS) avec
    attaque rapide / relâchement lent et hystérésis spatiale sur les bords :
    les doigts, épaules et contours suivent le mouvement réel sans clignoter,
    et les mauvaises détections momentanées ne percent pas le masque ;
  * remise à zéro exacte à chaque changement de plan (les trames dupliquées
    réutilisent le masque précédent) ;
  * contraste serré + filtre guidé de petit rayon pour un contour net et
    anti-aliasé accroché aux vrais bords (cheveux, mains, vêtements).

Trois commandes :
  analyze    — échantillonne la vidéo (grille d'occupation de la personne par
               instant + débuts de plans exacts, pour le placement par plan).
  masks      — génère les masques d'occlusion de l'aperçu (PNG RGBA dont le
               canal alpha vaut 255 - personne), à la cadence demandée.
  maskvideo  — génère une vidéo de masque en niveaux de gris (même cadence
               que la source) pour le rendu FFmpeg. `masks` et `maskvideo`
               partagent exactement le même pipeline temporel.

Toute la sortie standard est en UTF-8 ; les lignes « PROGRESS n » indiquent
l'avancement (0-100) au processus principal.
"""
from __future__ import annotations

import argparse
import base64
import json
import math
import os
import subprocess
import sys
import time

import cv2
import numpy as np

# Révision du pipeline de masque (à incrémenter si le rendu change).
MATTE_REVISION = 4
# Révision du format de l'analyse de placement (grille + débuts de plans).
ANALYSIS_REVISION = 4
# Seuil de différence moyenne (vignettes grises 64x36) d'un changement de plan.
CUT_GRAY_DIFF = 12.0
# Durée minimale d'un plan (s) : les découpes plus rapprochées sont fusionnées.
MIN_SHOT_SEC = 0.4

# --------------------------------------------------------------------------- #
# Réglages du suivi / de la stabilisation temporelle                          #
# --------------------------------------------------------------------------- #
# Cadence d'inférence (Hz) : ~30 détections/s sur les trames réellement
# nouvelles ; entre deux détections, les masques sont propagés par flot optique.
DETECT_HZ = 30.0
# Différence moyenne (niveaux de gris, résolution de travail) et part de
# pixels fortement modifiés en dessous desquelles une trame est considérée
# comme dupliquée (même contenu décodé, bruit de compression résiduel).
DUP_DIFF = 0.60
DUP_PIXEL = 10          # écart de niveau (0..255) compté comme changement net
DUP_CHANGED_FRAC = 0.0005
# Durée de vie d'une piste sans aucune détection associée (s).
TRACK_TTL = 0.30
# Constante de temps (s) de l'effacement progressif d'une piste perdue : évite
# un « pop » brutal si une personne sort du cadre ou n'est plus détectée.
TRACK_FADE = 0.07
# Constantes de temps (s) du filtrage temporel : attaque rapide quand la
# personne apparaît, relâchement lent (hystérésis) quand une zone disparaît.
TAU_RISE = 0.030
TAU_FALL = 0.40
TAU_FALL_FAST = 0.045
# Distance (px en résolution de travail) au masque brut en dessous de laquelle
# une zone qui disparaît est traitée comme un bord fin (doigts, mèches) ou une
# fluctuation du réseau et relâchée lentement (hystérésis spatiale) ; au-delà
# (zone réellement quittée par la personne), elle se relâche plus vite.
EDGE_KEEP_PX = 32.0
# Porte d'attaque : une zone nouvelle située au-delà de cette distance (px de
# travail) du masque stable précédent (lobe isolé apparu sur une seule
# détection) monte lentement et n'a donc pas le temps de clignoter. Pour être
# acceptée vite, elle doit être confirmée par le masque brut à la détection
# suivante (carte `cand` compensée en mouvement).
RISE_GATE_PX = 8.0
RISE_GATE_GAIN = 0.04
CAND_TAU = 0.030
CAND_CONFIRM = 0.60
# Durée (s) pendant laquelle une détection incohérente (masque effondré ou
# déformé) est ignorée au profit de la propagation avant de l'accepter.
INCONSISTENT_GRACE = 0.30
# Seuils de confiance des détections.
SCORE_LOW = 0.10       # candidats transmis au suivi (pistes existantes)
SCORE_NEW = 0.32       # score minimal pour créer une piste
SCORE_SURE = 0.55      # score suffisant pour créer une piste immédiatement
# Une trame dont le contenu est identique à la précédente (doublon de cadence,
# 30 i/s dans un conteneur 60/120 i/s, ralenti…) réutilise exactement la même
# matte : stabilité parfaite et aucun calcul d'inférence inutile.
# Paramètres du raffinement final (contour net anti-aliasé).
RAW_LO = 0.16
RAW_HI = 0.56
CURVE_LO = 0.34
CURVE_HI = 0.66
GUIDE_EPS = 2.5e-3


def emit_progress(pct: float) -> None:
    sys.stdout.write("PROGRESS %d\n" % int(max(0, min(100, round(pct)))))
    sys.stdout.flush()


def emit_line(text: str) -> None:
    sys.stdout.write(text + "\n")
    sys.stdout.flush()


# --------------------------------------------------------------------------- #
# Dimensions / recadrage (identiques à src/shared/catalog.ts)                 #
# --------------------------------------------------------------------------- #

def even_floor(n: float) -> int:
    return max(2, int(math.floor(n / 2.0)) * 2)


def output_aspect_value(aspect: str, sw: int, sh: int) -> float:
    if aspect == "9:16":
        return 9.0 / 16.0
    if aspect == "16:9":
        return 16.0 / 9.0
    if aspect == "1:1":
        return 1.0
    if sw > 0 and sh > 0:
        return sw / sh
    return 16.0 / 9.0


def native_crop_size(sw: int, sh: int, aspect: str):
    if aspect == "source":
        return even_floor(sw), even_floor(sh)
    ratio = output_aspect_value(aspect, sw, sh)
    if sw / sh > ratio:
        h = even_floor(sh)
        w = min(even_floor(sw), even_floor(h * ratio))
    else:
        w = even_floor(sw)
        h = min(even_floor(sh), even_floor(w / ratio))
    return max(2, w), max(2, h)


def crop_rect(sw: int, sh: int, aspect: str):
    cw, ch = native_crop_size(sw, sh, aspect)
    cw = max(2, min(sw, cw))
    ch = max(2, min(sh, ch))
    x0 = int(math.floor((sw - cw) / 2))
    y0 = int(math.floor((sh - ch) / 2))
    return x0, y0, cw, ch


def grid_dims(cw: int, ch: int, long_side: int = 64):
    if cw >= ch:
        cols = long_side
        rows = int(max(16, min(long_side, round(long_side * ch / cw))))
    else:
        rows = long_side
        cols = int(max(16, min(long_side, round(long_side * cw / ch))))
    return cols, rows


def preview_dims(cw: int, ch: int, size: int):
    if ch >= cw:
        out_h = size
        out_w = max(2, int(round(size * cw / ch)))
    else:
        out_w = size
        out_h = max(2, int(round(size * ch / cw)))
    return out_w, out_h


# --------------------------------------------------------------------------- #
# Raffinement du masque (netteté, stabilité temporelle, contour guidé)        #
# --------------------------------------------------------------------------- #

def smoothstep(x: np.ndarray) -> np.ndarray:
    t = np.clip(x, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def guided_filter(guide_u8: np.ndarray, src: np.ndarray, radius: int, eps: float) -> np.ndarray:
    """Filtre guidé (He et al.) en niveaux de gris, noyaux locaux rapides."""
    I = guide_u8.astype(np.float32) * (1.0 / 255.0)
    p = src.astype(np.float32)
    k = (2 * radius + 1, 2 * radius + 1)
    mean_I = cv2.boxFilter(I, -1, k, borderType=cv2.BORDER_REFLECT)
    mean_p = cv2.boxFilter(p, -1, k, borderType=cv2.BORDER_REFLECT)
    corr_I = cv2.boxFilter(I * I, -1, k, borderType=cv2.BORDER_REFLECT)
    corr_Ip = cv2.boxFilter(I * p, -1, k, borderType=cv2.BORDER_REFLECT)
    var_I = corr_I - mean_I * mean_I
    cov_Ip = corr_Ip - mean_I * mean_p
    a = cov_Ip / (var_I + eps)
    b = mean_p - a * mean_I
    mean_a = cv2.boxFilter(a, -1, k, borderType=cv2.BORDER_REFLECT)
    mean_b = cv2.boxFilter(b, -1, k, borderType=cv2.BORDER_REFLECT)
    q = mean_a * I + mean_b
    return np.clip(q, 0.0, 1.0)


def box_iou(a: np.ndarray, b: np.ndarray) -> float:
    """IoU de deux boîtes [x0, y0, x1, y1]."""
    xx0 = max(float(a[0]), float(b[0]))
    yy0 = max(float(a[1]), float(b[1]))
    xx1 = min(float(a[2]), float(b[2]))
    yy1 = min(float(a[3]), float(b[3]))
    inter = max(0.0, xx1 - xx0) * max(0.0, yy1 - yy0)
    ua = max(0.0, float(a[2]) - float(a[0])) * max(0.0, float(a[3]) - float(a[1]))
    ub = max(0.0, float(b[2]) - float(b[0])) * max(0.0, float(b[3]) - float(b[1]))
    return inter / max(1e-6, ua + ub - inter)


def raw_curve(mask: np.ndarray) -> np.ndarray:
    """Étirement de contraste du masque brut (0,16 -> 0, 0,56 -> 1)."""
    return smoothstep((mask - RAW_LO) / (RAW_HI - RAW_LO)).astype(np.float32)


class MaskStabilizer:
    """Suivi multi-personnes et stabilisation temporelle du masque.

    Le réseau est exécuté à ~30 Hz sur les trames réellement nouvelles ; entre
    deux détections, chaque piste est propagée par flot optique (DIS). Un
    filtrage asymétrique (attaque rapide, relâchement lent avec hystérésis
    spatiale près des bords) absorbe le bruit du réseau et les détections
    momentanément manquantes sans retarder les mouvements réels.
    """

    def __init__(self, work_w: int, work_h: int, detect_hz: float = DETECT_HZ):
        self.work_w = int(work_w)
        self.work_h = int(work_h)
        self.detect_interval = 1.0 / max(1.0, float(detect_hz))
        # Rayon du filtre guidé : petit (contour net, pas de halo large).
        self.radius = max(2, int(round(min(self.work_w, self.work_h) / 180.0)))
        self.core_kernel = cv2.getStructuringElement(
            cv2.MORPH_ELLIPSE, (2 * self.radius + 1, 2 * self.radius + 1)
        )
        self.dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_FAST)
        try:
            self.dis.setUseSpatialPropagation(True)
        except Exception:
            pass
        self.grid_x, self.grid_y = np.meshgrid(
            np.arange(self.work_w, dtype=np.float32),
            np.arange(self.work_h, dtype=np.float32),
        )
        self.tracks = []
        self.pending = []
        self.next_id = 1
        self.prev_gray: np.ndarray | None = None
        self.prev_thumb: np.ndarray | None = None
        self.prev_matte: np.ndarray | None = None
        self.last_content_t: float | None = None
        self.last_detect_t = -1e9
        # Déplacement global cumulé (px de travail) depuis la dernière coupe,
        # pour replacer les boîtes des détections en attente de confirmation.
        self.shift_acc = np.zeros(2, dtype=np.float32)

    def reset(self) -> None:
        self.tracks = []
        self.pending = []
        self.prev_gray = None
        self.prev_matte = None
        self.last_detect_t = -1e9
        self.shift_acc = np.zeros(2, dtype=np.float32)

    def _detect(self, frame_work: np.ndarray, seg, rect=None):
        """Détections à la résolution de travail, masques étirés (0..1).

        `frame_work` est déjà recadré et redimensionné à (work_w, work_h) :
        les boîtes et les masques renvoyés sont directement dans ce repère.
        """
        dets = seg.detect(frame_work, out_size=(self.work_w, self.work_h), rect=None)
        rect = (0, 0, self.work_w, self.work_h)
        rx, ry, rw, rh = rect
        sx = self.work_w / float(rw)
        sy = self.work_h / float(rh)
        out = []
        for d in dets:
            bx0 = max(0.0, min(float(self.work_w), (d["box"][0] - rx) * sx))
            by0 = max(0.0, min(float(self.work_h), (d["box"][1] - ry) * sy))
            bx1 = max(0.0, min(float(self.work_w), (d["box"][2] - rx) * sx))
            by1 = max(0.0, min(float(self.work_h), (d["box"][3] - ry) * sy))
            if bx1 - bx0 < 4.0 or by1 - by0 < 4.0:
                continue
            out.append({
                "mask": raw_curve(d["mask"]),
                "box": np.array([bx0, by0, bx1, by1], dtype=np.float32),
                "score": float(d["score"]),
            })
        return out

    def _add_track(self, det, t: float) -> None:
        self.tracks.append({
            "id": self.next_id,
            "mask": det["mask"].copy(),
            "cand": np.zeros((self.work_h, self.work_w), dtype=np.float32),
            "box": det["box"].copy(),
            "score": float(det["score"]),
            "hits": 1,
            "last_seen": t,
            "inconsistent": 0.0,
        })
        self.next_id += 1

    def _update_track(self, tr, det, wprev: np.ndarray | None, cprev: np.ndarray | None, dt: float, t: float) -> None:
        R = det["mask"]
        if wprev is None:
            wprev = tr["mask"] if tr["mask"].shape == R.shape else np.zeros_like(R)
        if cprev is None or cprev.shape != R.shape:
            cprev = np.zeros_like(R)
        h, w = R.shape
        # Région active : boîte de la détection + support du masque propagé,
        # élargie de la marge d'hystérésis. Tout le reste est nul ou conservé.
        d = det["box"]
        rx0 = float(d[0]); ry0 = float(d[1]); rx1 = float(d[2]); ry1 = float(d[3])
        low = wprev[::4, ::4]
        ys, xs = np.nonzero(low > 0.05)
        if len(xs):
            rx0 = min(rx0, float(xs.min() * 4)); ry0 = min(ry0, float(ys.min() * 4))
            rx1 = max(rx1, float((xs.max() + 1) * 4)); ry1 = max(ry1, float((ys.max() + 1) * 4))
        pad = int(EDGE_KEEP_PX) + 6
        ix0 = max(0, int(math.floor(rx0)) - pad)
        iy0 = max(0, int(math.floor(ry0)) - pad)
        ix1 = min(w, int(math.ceil(rx1)) + pad)
        iy1 = min(h, int(math.ceil(ry1)) + pad)
        if ix1 <= ix0 or iy1 <= iy0:
            tr["mask"] = wprev.astype(np.float32, copy=True)
            tr["cand"] = cprev
            tr["box"] = det["box"].copy()
            tr["score"] = 0.6 * float(tr["score"]) + 0.4 * float(det["score"])
            tr["last_seen"] = t
            tr["hits"] += 1
            return

        sl = (slice(iy0, iy1), slice(ix0, ix1))
        Wp = wprev[sl]
        Rc = R[sl]
        prev_bin = Wp >= 0.5
        raw_bin = Rc >= 0.5
        ar_prev = float(np.count_nonzero(prev_bin))
        ar_raw = float(np.count_nonzero(raw_bin))
        inter = float(np.count_nonzero(prev_bin & raw_bin))
        union = ar_prev + ar_raw - inter
        iou = inter / union if union > 0.0 else 1.0
        ratio = (ar_raw / ar_prev) if ar_prev > 100.0 else 1.0
        inconsistent = (ar_prev > 200.0) and (iou < 0.42 or ratio < 0.55 or ratio > 1.9)
        if inconsistent:
            tr["inconsistent"] += dt
            trust = tr["inconsistent"] >= INCONSISTENT_GRACE
        else:
            tr["inconsistent"] = 0.0
            trust = True

        # Carte de confirmation des zones nouvelles : le masque brut doit
        # persister à la détection suivante pour qu'un lobe isolé (doigt, pan
        # de vêtement mal détouré) soit accepté à pleine vitesse. Un lobe qui
        # n'apparaît qu'à une seule détection reste donc sous le seuil et ne
        # clignote pas dans le texte.
        c_prev = cprev[sl]
        raw_ev = (Rc >= 0.5).astype(np.float32)
        a_cand = 1.0 - math.exp(-dt / CAND_TAU)
        confirmed = c_prev >= CAND_CONFIRM
        out_cand = cprev
        out_cand[sl] = np.clip(c_prev + a_cand * (raw_ev - c_prev), 0.0, 1.0)
        tr["cand"] = out_cand

        delta = Rc - Wp
        if not trust:
            # Détection momentanément effondrée ou déformée : on conserve la
            # propagation (masque déplacé par le flot) et on n'ajoute que
            # prudemment les zones nouvelles.
            a_rise = (1.0 - math.exp(-dt / TAU_RISE)) * 0.25
            P = Wp + np.where(delta > 0.0, a_rise * delta, 0.0)
        else:
            conf = max(0.1, min(1.0, (float(det["score"]) - 0.15) / 0.45))
            a_rise = (1.0 - math.exp(-dt / TAU_RISE)) * (0.55 + 0.45 * conf)
            a_fall_slow = (1.0 - math.exp(-dt / TAU_FALL)) * (0.35 + 0.65 * conf)
            a_fall_fast = 1.0 - math.exp(-dt / TAU_FALL_FAST)
            # Relâchement : près d'un bord fin (doigts, mèche) la zone reste
            # accrochée au masque brut (hystérésis spatiale, relâchement lent) ;
            # loin de toute personne détectée, elle a réellement disparu et
            # s'efface vite.
            dist_raw = cv2.distanceTransform((Rc < 0.5).astype(np.uint8), cv2.DIST_L2, 3)
            a_fall = np.where(dist_raw <= EDGE_KEEP_PX, a_fall_slow, a_fall_fast).astype(np.float32)
            # Attaque : immédiate près du masque stable précédent (vrai
            # mouvement, le flot a déjà déplacé le masque), prudente au-delà
            # sauf si le masque brut confirme la zone sur deux détections.
            dist_prev = cv2.distanceTransform((Wp < 0.5).astype(np.uint8), cv2.DIST_L2, 3)
            gate = np.where((dist_prev <= RISE_GATE_PX) | confirmed, 1.0, RISE_GATE_GAIN).astype(np.float32)
            a_rise_map = a_rise * gate
            a = np.where(delta >= 0.0, a_rise_map, a_fall).astype(np.float32)
            P = Wp + a * delta

        # Base : masque propagé par le flot (ou masque précédent tel quel).
        # Hors de la région active, la propagation est conservée telle quelle.
        base = wprev if wprev is not None else tr["mask"]
        out_mask = base
        out_mask[sl] = np.clip(P, 0.0, 1.0)
        tr["mask"] = out_mask
        tr["box"] = det["box"].copy()
        tr["score"] = 0.6 * float(tr["score"]) + 0.4 * float(det["score"])
        tr["last_seen"] = t
        tr["hits"] += 1

    def _finalize(self, union: np.ndarray, gray: np.ndarray) -> np.ndarray:
        p = smoothstep((union - CURVE_LO) / (CURVE_HI - CURVE_LO)).astype(np.float32)
        q = guided_filter(gray, p, self.radius, GUIDE_EPS)
        matte = smoothstep((q - 0.36) / 0.28).astype(np.float32)
        if float(union.max()) > 0.0:
            core = cv2.erode((union >= 0.5).astype(np.uint8), self.core_kernel)
            np.maximum(matte, core.astype(np.float32), out=matte)
        return matte

    def step(self, frame_work: np.ndarray, t: float, seg, rect) -> np.ndarray:
        """Une trame de travail -> matte stabilisée (float32 0..1, work_w x work_h)."""
        gray = cv2.cvtColor(frame_work, cv2.COLOR_BGR2GRAY)
        thumb = cv2.cvtColor(
            cv2.resize(frame_work, (64, 36), interpolation=cv2.INTER_AREA),
            cv2.COLOR_BGR2GRAY,
        ).astype(np.float32)
        first = self.prev_thumb is None
        diff = 0.0 if first else float(np.abs(thumb - self.prev_thumb).mean())
        cut = (not first) and diff > CUT_GRAY_DIFF
        gray_diff = 0.0
        changed_frac = 0.0
        if self.prev_gray is not None:
            ad = cv2.absdiff(gray, self.prev_gray)
            gray_diff = float(cv2.mean(ad)[0])
            changed_frac = cv2.countNonZero(cv2.compare(ad, DUP_PIXEL, cv2.CMP_GT)) / float(ad.size)
        if self.last_content_t is None:
            dt = 1.0 / 60.0
        else:
            dt = max(1.0 / 240.0, min(0.25, t - self.last_content_t))
        self.prev_thumb = thumb

        if first or cut:
            self.reset()
        startup = first or cut

        # Trame dupliquée (même contenu décodé, au bruit de compression près) :
        # on réutilise la matte précédente telle quelle — stabilité parfaite et
        # aucun calcul inutile. Le critère combine l'écart moyen ET la part de
        # pixels nettement modifiés : un lent mouvement réel (faible écart
        # moyen mais bords qui changent) reste traité, alors qu'un doublon
        # bruité (écart diffus, aucun pixel net) est bien reconnu.
        if (
            not startup
            and self.prev_matte is not None
            and self.prev_gray is not None
            and gray_diff < DUP_DIFF
            and changed_frac < DUP_CHANGED_FRAC
        ):
            return self.prev_matte
        self.last_content_t = t

        # Flot optique trame courante -> trame précédente (propagation des
        # masques ET des cartes de confirmation, décalage global des boîtes).
        gshift = np.zeros(2, dtype=np.float32)
        wpred = {}
        cpred = {}
        if self.prev_gray is not None and (self.tracks or self.pending):
            flow = self.dis.calc(gray, self.prev_gray, None)
            sub = flow[::8, ::8]
            gshift = np.array(
                [-float(np.median(sub[..., 0])), -float(np.median(sub[..., 1]))],
                dtype=np.float32,
            )
            self.shift_acc = self.shift_acc + gshift
            mx = self.grid_x + flow[..., 0]
            my = self.grid_y + flow[..., 1]
            for tr in self.tracks:
                wpred[tr["id"]] = cv2.remap(
                    tr["mask"], mx, my, cv2.INTER_LINEAR,
                    borderMode=cv2.BORDER_CONSTANT, borderValue=0.0,
                )
                cpred[tr["id"]] = cv2.remap(
                    tr["cand"], mx, my, cv2.INTER_LINEAR,
                    borderMode=cv2.BORDER_CONSTANT, borderValue=0.0,
                )
            if self.tracks and (abs(float(gshift[0])) > 1e-6 or abs(float(gshift[1])) > 1e-6):
                dx = float(gshift[0])
                dy = float(gshift[1])
                for tr in self.tracks:
                    b = tr["box"]
                    nx0 = min(float(self.work_w), max(0.0, float(b[0]) + dx))
                    nx1 = min(float(self.work_w), max(0.0, float(b[2]) + dx))
                    ny0 = min(float(self.work_h), max(0.0, float(b[1]) + dy))
                    ny1 = min(float(self.work_h), max(0.0, float(b[3]) + dy))
                    b[0], b[1], b[2], b[3] = nx0, ny0, nx1, ny1

        need_detect = (
            startup
            or not self.tracks
            or (t - self.last_detect_t) >= self.detect_interval - 1e-6
        )
        dets = self._detect(frame_work, seg, rect) if need_detect else None
        if need_detect:
            self.last_detect_t = t

        if dets is None:
            # Propagation pure entre deux détections (aucune piste n'expire ici :
            # l'expiration est évaluée à chaque trame de détection).
            for tr in self.tracks:
                if tr["id"] in wpred:
                    tr["mask"] = wpred[tr["id"]]
                    tr["cand"] = cpred[tr["id"]]
        else:
            matched_tr = set()
            matched_det = set()
            pairs = []
            for ti, tr in enumerate(self.tracks):
                pred = tr["box"]
                for di, d in enumerate(dets):
                    iou = box_iou(pred, d["box"])
                    if iou >= 0.12 and (d["score"] >= 0.30 or iou >= 0.30):
                        pairs.append((iou, ti, di))
            pairs.sort(key=lambda p: -p[0])
            for _iou, ti, di in pairs:
                if ti in matched_tr or di in matched_det:
                    continue
                matched_tr.add(ti)
                matched_det.add(di)
                self._update_track(
                    self.tracks[ti], dets[di],
                    wpred.get(self.tracks[ti]["id"]),
                    cpred.get(self.tracks[ti]["id"]),
                    dt, t,
                )

            # Pistes non appariées : maintien par propagation tant qu'elles sont
            # récentes ; au-delà de TRACK_TTL, effacement progressif puis retrait.
            keep_tracks = []
            for ti, tr in enumerate(self.tracks):
                if ti not in matched_tr:
                    if tr["id"] in wpred:
                        tr["mask"] = wpred[tr["id"]]
                        tr["cand"] = cpred[tr["id"]]
                    if (t - tr["last_seen"]) > TRACK_TTL:
                        tr["mask"] = tr["mask"] * math.exp(-dt / TRACK_FADE)
                if float(tr["mask"].max()) > 0.02:
                    keep_tracks.append(tr)
            self.tracks = keep_tracks

            # Nouvelles pistes : au démarrage ou après une coupe, toutes les
            # détections suffisamment fiables sont prises immédiatement (pas de
            # personne manquante pendant les premières trames) ; en cours de
            # plan, les scores moyens doivent être confirmés par deux
            # détections consécutives (évite les faux positifs d'une trame).
            new_pending = []
            for di, d in enumerate(dets):
                if di in matched_det or d["score"] < SCORE_NEW:
                    continue
                best = None
                for pi, p in enumerate(self.pending):
                    if p.get("used"):
                        continue
                    ds = self.shift_acc - p["shift"]
                    pbox = p["box"] + np.array(
                        [ds[0], ds[1], ds[0], ds[1]], dtype=np.float32
                    )
                    iou = box_iou(pbox, d["box"])
                    if iou >= 0.30 and (best is None or iou > best[0]):
                        best = (iou, pi)
                if best is not None:
                    self.pending[best[1]]["used"] = True
                    self._add_track(d, t)
                elif startup or d["score"] >= SCORE_SURE:
                    self._add_track(d, t)
                else:
                    new_pending.append({
                        "box": d["box"].copy(),
                        "score": float(d["score"]),
                        "t": t,
                        "used": False,
                        "shift": self.shift_acc.copy(),
                    })
            kept = [p for p in self.pending if (not p.get("used")) and (t - p["t"] <= 0.20)]
            self.pending = kept + new_pending

        union = np.zeros((self.work_h, self.work_w), dtype=np.float32)
        for tr in self.tracks:
            np.maximum(union, tr["mask"], out=union)
        matte = self._finalize(union, gray)
        self.prev_gray = gray
        self.prev_matte = matte
        return matte


# --------------------------------------------------------------------------- #
# Segmentation YOLO11n-seg (ONNX)                                             #
# --------------------------------------------------------------------------- #

class PersonSegmenter:
    def __init__(self, model_path: str, threads: int):
        import onnxruntime as ort

        if not os.path.isfile(model_path):
            raise RuntimeError("MODELE_INTROUVABLE: " + model_path)
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(1, threads)
        so.inter_op_num_threads = 1
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.log_severity_level = 3
        self.sess = ort.InferenceSession(model_path, sess_options=so, providers=["CPUExecutionProvider"])
        self.input_name = self.sess.get_inputs()[0].name
        self.size = 640
        self.min_score = SCORE_NEW
        self.low_score = SCORE_LOW
        self.pre_nms = 300
        self.max_det = 8

    def _letterbox(self, img: np.ndarray):
        h, w = img.shape[:2]
        size = self.size
        r = min(size / float(h), size / float(w))
        nw = int(round(w * r))
        nh = int(round(h * r))
        resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
        canvas = np.full((size, size, 3), 114, dtype=np.uint8)
        dx = (size - nw) // 2
        dy = (size - nh) // 2
        canvas[dy:dy + nh, dx:dx + nw] = resized
        return canvas, r, dx, dy, nw, nh

    @staticmethod
    def _nms(boxes: np.ndarray, scores: np.ndarray, iou_thr: float = 0.45):
        """Suppression des doublons (même personne détectée plusieurs fois)."""
        if len(scores) <= 1:
            return list(range(len(scores)))
        x1 = boxes[:, 0] - boxes[:, 2] / 2.0
        y1 = boxes[:, 1] - boxes[:, 3] / 2.0
        x2 = boxes[:, 0] + boxes[:, 2] / 2.0
        y2 = boxes[:, 1] + boxes[:, 3] / 2.0
        areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
        order = np.argsort(-scores)
        keep = []
        while order.size > 0:
            i = int(order[0])
            keep.append(i)
            if order.size == 1:
                break
            rest = order[1:]
            xx1 = np.maximum(x1[i], x1[rest])
            yy1 = np.maximum(y1[i], y1[rest])
            xx2 = np.minimum(x2[i], x2[rest])
            yy2 = np.minimum(y2[i], y2[rest])
            inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
            iou = inter / np.maximum(1e-6, areas[i] + areas[rest] - inter)
            order = rest[iou <= iou_thr]
        return keep

    def detect(self, frame_bgr: np.ndarray, out_size=None, rect=None):
        """Détections de personnes individuelles (masques bruts 0..1).

        La NMS est appliquée sur TOUS les candidats (plafonnés à 300) avant de
        limiter à `max_det` : les doublons d'une personne très confiante ne
        peuvent plus évincer une seconde personne.
        """
        h, w = frame_bgr.shape[:2]
        lb, r, dx, dy, nw, nh = self._letterbox(frame_bgr)
        x = lb[:, :, ::-1].astype(np.float32).transpose(2, 0, 1)[None] / 255.0
        out0, out1 = self.sess.run(None, {self.input_name: np.ascontiguousarray(x)})
        pred = out0[0]  # (116, 8400)
        protos = out1[0]  # (32, 160, 160)
        scores = pred[4, :]  # classe 0 = personne
        keep = np.nonzero(scores > self.low_score)[0]

        if rect is not None:
            rx, ry, rw, rh = rect
        else:
            rx, ry, rw, rh = 0, 0, w, h
        if out_size is None:
            ow, oh = rw, rh
        else:
            ow, oh = int(out_size[0]), int(out_size[1])
        ow = max(2, ow)
        oh = max(2, oh)
        if keep.size == 0:
            return []

        order_all = keep[np.argsort(-scores[keep])][: self.pre_nms]
        boxes_all = pred[:4, order_all].T  # cx, cy, w, h (espace 640)
        sc_all = scores[order_all]
        keep_idx = self._nms(boxes_all, sc_all)[: self.max_det]
        boxes = boxes_all[keep_idx]
        sc = sc_all[keep_idx]
        coeffs = pred[84:, order_all[keep_idx]].T  # (n, 32)

        m = coeffs @ protos.reshape(32, -1)
        m = 1.0 / (1.0 + np.exp(-np.clip(m, -30.0, 30.0)))
        m = m.reshape(-1, 160, 160).astype(np.float32)

        # Région utile (rect source) exprimée dans le repère 640x640 du letterbox.
        lx0 = dx + rx * r
        ly0 = dy + ry * r
        lx1 = dx + (rx + rw) * r
        ly1 = dy + (ry + rh) * r
        ix0 = int(max(0, min(self.size, math.floor(lx0))))
        iy0 = int(max(0, min(self.size, math.floor(ly0))))
        ix1 = int(max(0, min(self.size, math.ceil(lx1))))
        iy1 = int(max(0, min(self.size, math.ceil(ly1))))
        shrinking = (ix1 - ix0) >= ow and (iy1 - iy0) >= oh

        dets = []
        for i in range(len(sc)):
            mm = cv2.resize(m[i], (self.size, self.size), interpolation=cv2.INTER_LINEAR)
            cx, cy, bw, bh = boxes[i]
            bx0 = max(0, int(math.floor(cx - bw / 2.0)))
            by0 = max(0, int(math.floor(cy - bh / 2.0)))
            bx1 = min(self.size, int(math.ceil(cx + bw / 2.0)))
            by1 = min(self.size, int(math.ceil(cy + bh / 2.0)))
            if bx1 <= bx0 or by1 <= by0:
                continue
            sub = np.zeros_like(mm)
            sub[by0:by1, bx0:bx1] = mm[by0:by1, bx0:bx1]
            roi = sub[iy0:iy1, ix0:ix1]
            mask = cv2.resize(
                roi,
                (ow, oh),
                interpolation=cv2.INTER_AREA if shrinking else cv2.INTER_LINEAR,
            )
            np.clip(mask, 0.0, 1.0, out=mask)
            x0 = max(0.0, ((cx - bw / 2.0) - dx) / r)
            y0 = max(0.0, ((cy - bh / 2.0) - dy) / r)
            x1 = min(float(w), ((cx + bw / 2.0) - dx) / r)
            y1 = min(float(h), ((cy + bh / 2.0) - dy) / r)
            if x1 - x0 <= 1.0 or y1 - y0 <= 1.0:
                continue
            dets.append({
                "mask": mask.astype(np.float32),
                "box": [x0, y0, x1, y1],
                "score": float(sc[i]),
            })
        return dets

    def segment(self, frame_bgr: np.ndarray, out_size=None, rect=None):
        """Retourne (mask float32, boxes px source [x0,y0,x1,y1], scores).

        mask : probabilité personne (0..1) à la taille `out_size` (w, h),
        union pondérée par le score des détections retenues (analyse de placement).
        """
        h, w = frame_bgr.shape[:2]
        if rect is not None:
            rx, ry, rw, rh = rect
        else:
            rx, ry, rw, rh = 0, 0, w, h
        if out_size is None:
            ow, oh = rw, rh
        else:
            ow, oh = int(out_size[0]), int(out_size[1])
        ow = max(2, ow)
        oh = max(2, oh)
        dets = self.detect(frame_bgr, out_size=(ow, oh), rect=rect)
        mask = np.zeros((oh, ow), dtype=np.float32)
        px_boxes = []
        out_scores = []
        for d in dets:
            if d["score"] < self.min_score:
                continue
            np.maximum(mask, d["mask"] * d["score"], out=mask)
            px_boxes.append(d["box"])
            out_scores.append(d["score"])
        return mask, px_boxes, out_scores


def open_video(path: str):
    if not os.path.isfile(path):
        raise RuntimeError("VIDEO_INTROUVABLE: " + path)
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise RuntimeError("VIDEO_ILLISIBLE: " + path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not fps or not math.isfinite(fps) or fps <= 0.5:
        fps = 30.0
    w = int(round(cap.get(cv2.CAP_PROP_FRAME_WIDTH)))
    h = int(round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
    frames = int(round(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0))
    return cap, float(fps), w, h, frames


def resolve_threads(value: int) -> int:
    if value and value > 0:
        return value
    cpu = os.cpu_count() or 4
    # Au-delà de 8 threads, onnxruntime sature les cœurs logiques et ralentit
    # fortement l'inférence (mesuré : 38 ms à 8 threads contre 71 ms à 10).
    return int(max(2, min(8, cpu)))


def clear_masks(out_dir: str) -> None:
    if not os.path.isdir(out_dir):
        return
    for name in os.listdir(out_dir):
        if name.startswith("mask-") and name.endswith(".png"):
            try:
                os.remove(os.path.join(out_dir, name))
            except OSError:
                pass
    try:
        os.remove(os.path.join(out_dir, "meta.json"))
    except OSError:
        pass


def write_preview_mask(out_dir: str, index: int, matte: np.ndarray, out_w: int, out_h: int) -> None:
    """PNG RGBA : alpha = 255 - personne (masque CSS pour l'aperçu).

    `matte` est le masque raffiné à la résolution de travail ; on le ramène à
    la taille de sortie (aire) pour un bord lisse.
    """
    resized = cv2.resize(matte, (out_w, out_h), interpolation=cv2.INTER_AREA)
    alpha = np.clip(255.0 - resized * 255.0 + 0.5, 0, 255).astype(np.uint8)
    rgba = np.empty((out_h, out_w, 4), dtype=np.uint8)
    rgba[:, :, 0] = 255
    rgba[:, :, 1] = 255
    rgba[:, :, 2] = 255
    rgba[:, :, 3] = alpha
    cv2.imwrite(os.path.join(out_dir, "mask-%05d.png" % index), rgba, [cv2.IMWRITE_PNG_COMPRESSION, 6])


def write_masks_meta(out_dir: str, aspect: str, eff_fps: float, out_w: int, out_h: int, count: int, duration: float, frames: int) -> None:
    meta = {
        "version": int(time.time() * 1000),
        "rev": MATTE_REVISION,
        "aspect": aspect,
        "fps": round(eff_fps, 5),
        "count": count,
        "width": out_w,
        "height": out_h,
        "digits": 5,
        "prefix": "mask-",
        "duration": round(duration, 4),
        "frames": frames,
    }
    meta_path = os.path.join(out_dir, "meta.json")
    tmp = meta_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(meta, fh)
    os.replace(tmp, meta_path)


def sample_stride(fps: float, target_fps: float) -> int:
    target = target_fps if target_fps and target_fps > 0 else 8.0
    return max(1, int(round(fps / target)))


def crop_frame(frame: np.ndarray, rect) -> np.ndarray:
    x0, y0, cw, ch = rect
    return frame[y0:y0 + ch, x0:x0 + cw]


def plan_preview_masks(total_est: int, fps: float, aspect: str, sw: int, sh: int, target_fps: float, size: int, work_size: int):
    """Stride, cadence effective et dimensions pour les masques d'aperçu."""
    x0, y0, cw, ch = crop_rect(sw, sh, aspect)
    stride = sample_stride(fps, target_fps)
    eff_fps = fps / stride
    est_samples = max(1, int(total_est / stride)) if total_est > 0 else 1
    # Plafond de sécurité : ~1800 masques maximum (vidéos longues).
    if total_est > 0 and est_samples > 1800:
        stride = max(stride, int(math.ceil(total_est / 1800.0)))
        eff_fps = fps / stride
        est_samples = max(1, int(total_est / stride))
    out_w, out_h = preview_dims(cw, ch, int(size))
    work_long = max(int(size), min(int(work_size), max(cw, ch)))
    work_w, work_h = preview_dims(cw, ch, work_long)
    # Le rognage natif est déjà fait par `rect` ; on travaille sur le crop.
    work_w, work_h = min(work_w, cw), min(work_h, ch)
    return {
        "x0": x0, "y0": y0, "cw": cw, "ch": ch,
        "stride": stride, "eff_fps": eff_fps, "est_samples": est_samples,
        "out_w": out_w, "out_h": out_h, "work_w": max(2, work_w), "work_h": max(2, work_h),
    }


# --------------------------------------------------------------------------- #
# Commande : analyze (grille d'occupation pour le placement)                  #
# --------------------------------------------------------------------------- #

def gray_thumb(frame: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(
        cv2.resize(frame, (64, 36), interpolation=cv2.INTER_AREA),
        cv2.COLOR_BGR2GRAY,
    )


def cmd_analyze(args) -> int:
    cap, fps, w, h, total_est = open_video(args.video)
    x0, y0, cw, ch = crop_rect(w, h, args.aspect)
    cols, rows = grid_dims(cw, ch, 64)
    stride = sample_stride(fps, float(args.fps))
    eff_fps = fps / stride
    est_samples = max(1, int(total_est / stride)) if total_est > 0 else 1
    # Plafond de sécurité : ~1800 échantillons maximum (≈ 4 min à 7,5 i/s).
    if total_est > 0 and est_samples > 1800:
        stride = max(stride, int(math.ceil(total_est / 1800.0)))
        eff_fps = fps / stride
        est_samples = max(1, int(total_est / stride))
    seg = PersonSegmenter(args.model, resolve_threads(args.threads))

    samples = []
    cut_events = []
    prev_thumb = None
    idx = 0
    produced = 0
    t_start = time.time()
    last_pct = -1
    rect = (x0, y0, cw, ch)
    while True:
        ok, frame = cap.read()
        if not ok or frame is None:
            break
        # Détection des changements de plan sur CHAQUE trame (vignettes grises
        # 64x36) : la coupe est localisée à la trame exacte près, sans
        # dépendre de la cadence d'échantillonnage de l'analyse.
        thumb = gray_thumb(frame)
        if prev_thumb is not None:
            diff = float(np.abs(thumb.astype(np.float32) - prev_thumb.astype(np.float32)).mean())
            if diff >= CUT_GRAY_DIFF:
                cut_events.append((idx / fps, diff))
        prev_thumb = thumb
        if idx % stride == 0:
            grid, boxes, _scores = seg.segment(frame, out_size=(cols, rows), rect=rect)
            grid = np.clip(grid, 0.0, 1.0)
            grid_u8 = np.clip(grid * 255.0 + 0.5, 0, 255).astype(np.uint8)
            # Boîte englobante des personnes dans le repère recadré (0..1).
            box = None
            if boxes:
                bx0 = min(b[0] for b in boxes)
                by0 = min(b[1] for b in boxes)
                bx1 = max(b[2] for b in boxes)
                by1 = max(b[3] for b in boxes)
                fx0 = min(1.0, max(0.0, (bx0 - x0) / cw))
                fy0 = min(1.0, max(0.0, (by0 - y0) / ch))
                fx1 = min(1.0, max(0.0, (bx1 - x0) / cw))
                fy1 = min(1.0, max(0.0, (by1 - y0) / ch))
                if fx1 - fx0 > 0.02 and fy1 - fy0 > 0.02:
                    box = [round(float(fx0), 4), round(float(fy0), 4), round(float(fx1), 4), round(float(fy1), 4)]
            samples.append({
                "t": round(idx / fps, 4),
                "mask": base64.b64encode(grid_u8.tobytes()).decode("ascii"),
                "box": box,
            })
            produced += 1
            pct = int(min(99.0, 100.0 * produced / est_samples))
            if pct != last_pct:
                last_pct = pct
                emit_progress(pct)
        idx += 1
    cap.release()

    total_frames = idx
    if total_frames <= 0 or not samples:
        raise RuntimeError("VIDEO_VIDE: aucune image décodée.")
    duration = total_frames / fps
    # Débuts de plans : on fusionne les découpes trop rapprochées (flash, fondu)
    # en gardant la plus marquée, avec une durée minimale de plan.
    cut_events.sort(key=lambda e: e[0])
    cuts = []
    for t, diff in cut_events:
        if t < MIN_SHOT_SEC or duration - t < MIN_SHOT_SEC:
            continue
        if cuts and t - cuts[-1][0] < MIN_SHOT_SEC:
            if diff > cuts[-1][1]:
                cuts[-1] = (t, diff)
            continue
        cuts.append((t, diff))
    shots = [0.0] + [round(t, 4) for t, _ in cuts]
    payload = {
        "version": ANALYSIS_REVISION,
        "aspect": args.aspect,
        "sampleFps": round(eff_fps, 5),
        "srcFps": round(fps, 4),
        "frames": total_frames,
        "duration": round(duration, 4),
        "crop": [x0, y0, cw, ch],
        "cols": cols,
        "rows": rows,
        "shots": shots,
        "samples": samples,
    }
    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, separators=(",", ":"))
    os.replace(tmp, args.out)
    emit_line("DONE samples=%d shots=%d frames=%d elapsed=%.1fs" % (len(samples), len(shots), total_frames, time.time() - t_start))
    return 0


# --------------------------------------------------------------------------- #
# Passage commun aperçu / export : même pipeline temporel, même horloge        #
# --------------------------------------------------------------------------- #

def run_matte_pass(cap, fps: float, rect, stride: int, work_w: int, work_h: int, seg, stabilizer, on_matte):
    """Produit une matte stabilisée pour chaque trame échantillonnée.

    `masks` (aperçu) et `maskvideo` (export) partagent exactement cette boucle :
    à cadence égale (stride=1), les deux sorties proviennent des mêmes trames,
    aux mêmes instants, avec le même suivi et la même stabilisation.
    Retourne (nombre de mattes produites, nombre de trames source parcourues).
    """
    src_idx = 0
    produced = 0
    while True:
        if stride > 1:
            if not cap.grab():
                break
            if src_idx % stride != 0:
                src_idx += 1
                continue
            ok, frame = cap.retrieve()
        else:
            ok, frame = cap.read()
        if not ok or frame is None:
            break
        frame_crop = crop_frame(frame, rect)
        if frame_crop.shape[1] != work_w or frame_crop.shape[0] != work_h:
            frame_work = cv2.resize(frame_crop, (work_w, work_h), interpolation=cv2.INTER_AREA)
        else:
            frame_work = frame_crop
        matte = stabilizer.step(frame_work, src_idx / fps, seg, rect)
        on_matte(produced, matte)
        produced += 1
        src_idx += 1
    return produced, src_idx


# --------------------------------------------------------------------------- #
# Commande : masks (aperçu, PNG RGBA : alpha = 255 - personne)                #
# --------------------------------------------------------------------------- #

def cmd_masks(args) -> int:
    cap, fps, w, h, total_est = open_video(args.video)
    plan = plan_preview_masks(total_est, fps, args.aspect, w, h, float(args.fps), int(args.size), int(args.work_size))
    x0, y0, cw, ch = plan["x0"], plan["y0"], plan["cw"], plan["ch"]
    rect = (x0, y0, cw, ch)
    stride = plan["stride"]
    eff_fps = plan["eff_fps"]
    est_samples = plan["est_samples"]
    out_w, out_h = plan["out_w"], plan["out_h"]
    work_w, work_h = plan["work_w"], plan["work_h"]
    seg = PersonSegmenter(args.model, resolve_threads(args.threads))
    stabilizer = MaskStabilizer(work_w, work_h, DETECT_HZ)

    out_dir = args.out_dir
    os.makedirs(out_dir, exist_ok=True)
    clear_masks(out_dir)

    last_pct = [-1]

    def on_matte(k: int, matte: np.ndarray) -> None:
        write_preview_mask(out_dir, k, matte, out_w, out_h)
        pct = int(min(99.0, 100.0 * (k + 1) / est_samples))
        if pct != last_pct[0]:
            last_pct[0] = pct
            emit_progress(pct)

    produced, total_frames = run_matte_pass(
        cap, fps, rect, stride, work_w, work_h, seg, stabilizer, on_matte
    )
    cap.release()
    if produced <= 0:
        raise RuntimeError("VIDEO_VIDE: aucune image décodée.")
    write_masks_meta(out_dir, args.aspect, eff_fps, out_w, out_h, produced, total_frames / fps, total_frames)
    emit_line("DONE count=%d fps=%.3f size=%dx%d" % (produced, eff_fps, out_w, out_h))
    return 0


# --------------------------------------------------------------------------- #
# Commande : maskvideo (export, niveaux de gris, même cadence que la source)  #
# --------------------------------------------------------------------------- #

def cmd_maskvideo(args) -> int:
    cap, fps, w, h, total_est = open_video(args.video)
    x0, y0, cw, ch = crop_rect(w, h, args.aspect)
    rect = (x0, y0, cw, ch)
    out_w = int(args.out_w)
    out_h = int(args.out_h)
    if out_w < 2 or out_h < 2 or out_w % 2 or out_h % 2:
        raise RuntimeError("DIMENSIONS_INVALIDES: %dx%d" % (out_w, out_h))
    ffmpeg = args.ffmpeg
    if not os.path.isfile(ffmpeg):
        raise RuntimeError("FFMPEG_INTROUVABLE: " + ffmpeg)
    seg = PersonSegmenter(args.model, resolve_threads(args.threads))

    # Résolution de travail : assez grande pour un contour précis, sans traiter
    # inutilement de la 4K (le masque est ensuite agrandi à la taille de sortie).
    work_long = max(int(args.work_size), 256)
    work_long = min(work_long, max(cw, ch))
    work_w, work_h = preview_dims(cw, ch, work_long)
    work_w, work_h = min(work_w, cw), min(work_h, ch)
    stabilizer = MaskStabilizer(work_w, work_h, DETECT_HZ)
    resize_up = (work_w != out_w) or (work_h != out_h)

    out_dir = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(out_dir, exist_ok=True)
    tmp_out = args.out + ".tmp.mkv"
    try:
        os.remove(tmp_out)
    except OSError:
        pass
    cmd = [
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "gray",
        "-s", "%dx%d" % (out_w, out_h),
        "-r", ("%.6f" % fps),
        "-i", "-",
        "-an",
        "-c:v", "ffv1", "-level", "3", "-pix_fmt", "gray", "-g", "1",
        "-threads", "2",
        tmp_out,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    est = max(1, total_est)
    last_pct = [-1]
    t_start = time.time()

    def on_matte(k: int, matte: np.ndarray) -> None:
        if resize_up:
            matte_out = cv2.resize(matte, (out_w, out_h), interpolation=cv2.INTER_LINEAR)
        else:
            matte_out = matte
        u8 = np.clip(matte_out * 255.0 + 0.5, 0, 255).astype(np.uint8)
        proc.stdin.write(u8.tobytes())
        idx = k + 1
        pct = int(100.0 * idx / est)
        if pct != last_pct[0]:
            last_pct[0] = pct
            emit_progress(float(min(99.0, 100.0 * idx / est)))
        if idx % 8 == 0:
            proc.stdin.flush()

    try:
        produced, total_frames = run_matte_pass(
            cap, fps, rect, 1, work_w, work_h, seg, stabilizer, on_matte
        )
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
        cap.release()
        raise
    cap.release()
    try:
        proc.stdin.close()
    except Exception:
        pass
    stderr = proc.stderr.read().decode("utf-8", "replace") if proc.stderr else ""
    code = proc.wait()
    if produced <= 0:
        raise RuntimeError("VIDEO_VIDE: aucune image décodée.")
    if code != 0:
        raise RuntimeError("FFMPEG_MASK: " + (stderr.strip()[-400:] or ("code %d" % code)))
    os.replace(tmp_out, args.out)
    emit_line("DONE frames=%d elapsed=%.1fs work=%dx%d out=%dx%d" % (produced, time.time() - t_start, work_w, work_h, out_w, out_h))
    return 0


# --------------------------------------------------------------------------- #

def main() -> int:
    parser = argparse.ArgumentParser(prog="vision.py")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_an = sub.add_parser("analyze")
    p_an.add_argument("--video", required=True)
    p_an.add_argument("--model", required=True)
    p_an.add_argument("--aspect", default="source")
    p_an.add_argument("--out", required=True)
    p_an.add_argument("--fps", type=float, default=8.0)
    p_an.add_argument("--threads", type=int, default=0)

    p_mk = sub.add_parser("masks")
    p_mk.add_argument("--video", required=True)
    p_mk.add_argument("--model", required=True)
    p_mk.add_argument("--aspect", default="source")
    p_mk.add_argument("--out-dir", required=True)
    p_mk.add_argument("--fps", type=float, default=60.0)
    p_mk.add_argument("--size", type=int, default=540)
    p_mk.add_argument("--work-size", type=int, default=960)
    p_mk.add_argument("--threads", type=int, default=0)

    p_mv = sub.add_parser("maskvideo")
    p_mv.add_argument("--video", required=True)
    p_mv.add_argument("--model", required=True)
    p_mv.add_argument("--aspect", default="source")
    p_mv.add_argument("--out-w", type=int, required=True)
    p_mv.add_argument("--out-h", type=int, required=True)
    p_mv.add_argument("--out", required=True)
    p_mv.add_argument("--ffmpeg", required=True)
    p_mv.add_argument("--work-size", type=int, default=960)
    p_mv.add_argument("--threads", type=int, default=0)

    args = parser.parse_args()
    try:
        if args.cmd == "analyze":
            return cmd_analyze(args)
        if args.cmd == "masks":
            return cmd_masks(args)
        if args.cmd == "maskvideo":
            return cmd_maskvideo(args)
        raise RuntimeError("Commande inconnue")
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write("ERROR: %s\n" % exc)
        sys.stderr.flush()
        return 1


if __name__ == "__main__":
    sys.exit(main())
