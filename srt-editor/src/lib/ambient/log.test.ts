import { describe, expect, it } from "vitest";
import { humanizeAmbientLog } from "./log";

describe("humanizeAmbientLog", () => {
  it("translates renderer, cache, encoder, and progress details", () => {
    expect(
      humanizeAmbientLog(
        "[long] Progress: 450/900 (50.0%)",
      ),
    ).toBe("วิดีโอแนวนอน · เรนเดอร์แล้ว 450 จาก 900 เฟรม (50.0%)");
    expect(
      humanizeAmbientLog("[short] Frame renderer: PyTorch CUDA (NVIDIA RTX)"),
    ).toBe("วิดีโอจัตุรัส · ตัวเรนเดอร์ภาพ: การ์ดจอ (NVIDIA RTX)");
    expect(
      humanizeAmbientLog("[long] Lazy GPU subtitle cache: 128 MiB maximum."),
    ).toBe("วิดีโอแนวนอน · แคชคำบรรยายบนการ์ดจอ จำกัดสูงสุด 128 MiB");
    expect(
      humanizeAmbientLog("[long] Video encoder: NVIDIA h264_nvenc"),
    ).toBe("วิดีโอแนวนอน · ตัวเข้ารหัสวิดีโอ: การ์ดจอ NVIDIA");
    expect(
      humanizeAmbientLog(
        "[long] Low CUDA memory (120 MiB free; 208 MiB needed); using NumPy CPU rendering.",
      ),
    ).toBe(
      "วิดีโอแนวนอน · หน่วยความจำการ์ดจอไม่พอ (เหลือ 120 MiB; ต้องใช้ 208 MiB); ใช้หน่วยประมวลผลหลักแทน",
    );
    expect(humanizeAmbientLog("Waveform rendered")).toBe(
      "สร้างภาพคลื่นเสียงเสร็จแล้ว",
    );
  });
});
