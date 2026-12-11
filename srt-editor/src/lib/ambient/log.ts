const MODES: Record<string, string> = {
  long: "แนวนอน",
  short: "จัตุรัส",
  vertical: "แนวตั้ง",
};

export function humanizeAmbientLog(line: string): string {
  let message = line.replace(/^\[(long|short|vertical)\]\s*/i, (_, mode: string) => {
    const key = mode.toLowerCase();
    return `วิดีโอ${MODES[key] ?? mode} · `;
  });

  message = message
    .replace(
      /Frame renderer:\s*PyTorch CUDA\s*\(([^)]+)\)/i,
      "ตัวเรนเดอร์ภาพ: การ์ดจอ ($1)",
    )
    .replace(/Frame renderer:\s*NumPy CPU/i, "ตัวเรนเดอร์ภาพ: หน่วยประมวลผลหลัก")
    .replace(
      /Low CUDA memory\s*\((.+?)\);\s*using NumPy CPU rendering\.?/i,
      "หน่วยความจำการ์ดจอไม่พอ ($1); ใช้หน่วยประมวลผลหลักแทน",
    )
    .replace(
      /CUDA assets unavailable;\s*falling back to NumPy CPU rendering\.?/i,
      "เตรียมทรัพยากรการ์ดจอไม่สำเร็จ; ใช้หน่วยประมวลผลหลักแทน",
    )
    .replace(
      /(\d+(?:\.\d+)?) MiB free;\s*(\d+(?:\.\d+)?) MiB needed/i,
      "เหลือ $1 MiB; ต้องใช้ $2 MiB",
    )
    .replace(
      /Lazy GPU subtitle cache:\s*(.+?)\s*maximum\.?/i,
      "แคชคำบรรยายบนการ์ดจอ จำกัดสูงสุด $1",
    )
    .replace(/Video encoder:\s*NVIDIA h264_nvenc/i, "ตัวเข้ารหัสวิดีโอ: การ์ดจอ NVIDIA")
    .replace(/Video encoder:\s*CPU libx264\s*\(fast\)/i, "ตัวเข้ารหัสวิดีโอ: หน่วยประมวลผลหลัก")
    .replace(
      /Progress:\s*(\d+)\/(\d+)\s*\((\d+(?:\.\d+)?)%\)/i,
      "เรนเดอร์แล้ว $1 จาก $2 เฟรม ($3%)",
    )
    .replace(/Waveform rendered/i, "สร้างภาพคลื่นเสียงเสร็จแล้ว")
    .replace(/Done!\s*Saved to:/i, "เสร็จแล้ว บันทึกที่:")
    .replace(/Loading SRT:/i, "กำลังอ่านไฟล์ซับ:")
    .replace(/Duration:\s*([\d.]+)s\s*\((\d+) frames @ (\d+)fps\), Cues:\s*(\d+)/i, "ความยาว $1 วินาที · $2 เฟรม ที่ $3 เฟรม/วินาที · ซับ $4 ท่อน")
    .replace(/Preparing layout metadata for (.+?) subtitle cues/i, "กำลังเตรียมรูปแบบซับ $1 ท่อน")
    .replace(/Initializing animated fluid backdrop(?:\s*\([^)]*\))?/i, "กำลังเตรียมฉากหลังเคลื่อนไหว");

  return message;
}
