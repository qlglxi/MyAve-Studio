# -*- coding: utf-8 -*-
"""
生成 P2-T07 探针用的三份测试音频（可复跑，覆盖同名文件）

为什么要自己造：这台机器上没有任何音频编码器（ffmpeg / lame / sox / flac 都没有），
而"三格式可播"这条验收要的是**浏览器真能解码**的文件，不能随手拿几个字节冒充。
所以：
  · wav  —— 标准库 wave 写一段 440Hz 正弦（真 PCM，一定可播）；
  · mp3  —— 手写 MPEG-1 Layer III 的"静音帧"（帧头 + 全 0 边信息/主数据）。
             这是 MP3 规范里合法的帧，解码出来是静音；实测 Chromium 认（时长 1.042s）；
  · flac —— 手写 STREAMINFO + 常量子帧（CONSTANT subframe），CRC-8/CRC-16 按规范算。
             常量子帧是 FLAC 里最省的一种子帧（整块同一个样本值），实测 Chromium 认（时长 1.022s）。

跑法（用随包 python 或任意有标准库的 python3 都行）：
  & '<python.exe>' apps/desktop/scripts/__fixtures__/audio/make-fixtures.py
"""
import math
import os
import struct
import wave

OUT = os.path.dirname(os.path.abspath(__file__))
RATE = 8000

# ---------------------------------------------------------------------------
# 1) WAV：真 PCM（8kHz / 8bit / 单声道 / 1 秒 440Hz 正弦）
# ---------------------------------------------------------------------------
frames = bytearray()
for i in range(RATE):
    v = int(128 + 90 * math.sin(2 * math.pi * 440 * i / RATE))
    frames.append(max(0, min(255, v)))
wav_path = os.path.join(OUT, 'tone-1s.wav')
with wave.open(wav_path, 'wb') as w:
    w.setnchannels(1)
    w.setsampwidth(1)
    w.setframerate(RATE)
    w.writeframes(bytes(frames))

# ---------------------------------------------------------------------------
# 2) MP3：静音帧 × 40（MPEG-1 Layer III / 128kbps / 44.1kHz / 立体声）
#    帧长 = 144 * 128000 / 44100 = 417 字节；每帧 26.12ms → 40 帧 ≈ 1.04 秒
# ---------------------------------------------------------------------------
MP3_FRAME = bytes([0xFF, 0xFB, 0x90, 0x00]) + bytes(417 - 4)
mp3_path = os.path.join(OUT, 'silence.mp3')
with open(mp3_path, 'wb') as f:
    f.write(MP3_FRAME * 40)

# ---------------------------------------------------------------------------
# 3) FLAC：STREAMINFO + 11 个常量子帧（44.1kHz / 16bit / 立体声 / 块长 4096）
#    11 * 4096 / 44100 ≈ 1.02 秒
# ---------------------------------------------------------------------------
BLOCK = 4096
FRAMES = 11
TOTAL = BLOCK * FRAMES


def crc8(data: bytes) -> int:
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def crc16(data: bytes) -> int:
    crc = 0
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x8005) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


streaminfo = bytearray(34)
struct.pack_into('>HH', streaminfo, 0, BLOCK, BLOCK)            # min / max blocksize
streaminfo[10] = (44100 >> 12) & 0xFF
streaminfo[11] = (44100 >> 4) & 0xFF
streaminfo[12] = ((44100 & 0x0F) << 4) | ((2 - 1) << 1) | (((16 - 1) >> 4) & 0x01)
streaminfo[13] = (((16 - 1) & 0x0F) << 4) | ((TOTAL >> 32) & 0x0F)
streaminfo[14] = (TOTAL >> 24) & 0xFF
streaminfo[15] = (TOTAL >> 16) & 0xFF
streaminfo[16] = (TOTAL >> 8) & 0xFF
streaminfo[17] = TOTAL & 0xFF
# 其余 18 字节是 MD5（全 0 = 不校验）

out = bytearray(b'fLaC')
out += bytes([0x80]) + (34).to_bytes(3, 'big') + streaminfo     # 最后一块元数据 + STREAMINFO
for n in range(FRAMES):
    hdr = bytearray()
    hdr += bytes([0xFF, 0xF8])          # 同步码 + 固定块长策略
    hdr += bytes([0xC9])                # 块长码 1100(=4096) + 采样率码 1001(=44100)
    hdr += bytes([0x18])                # 独立立体声 + 16bit + 保留位 0
    if n < 128:
        hdr += bytes([n])               # UTF-8 帧号
    else:
        hdr += bytes([0xC0 | (n >> 6), 0x80 | (n & 0x3F)])
    hdr += bytes([crc8(hdr)])
    body = bytearray()
    for _ in range(2):                  # 两个声道各一个常量子帧
        body += bytes([0x00])           # 零填充 + 类型 000000(CONSTANT) + wasted 0
        body += struct.pack('>h', 0)    # 常量值 = 0（静音）
    frame = bytes(hdr) + bytes(body)
    frame += crc16(frame).to_bytes(2, 'big')
    out += frame
flac_path = os.path.join(OUT, 'silence.flac')
with open(flac_path, 'wb') as f:
    f.write(out)

for p in (wav_path, mp3_path, flac_path):
    print(os.path.basename(p), os.path.getsize(p), 'bytes')
