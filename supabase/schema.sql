-- ============================================================
-- Bình Nước Xanh - Khởi tạo Database trên Supabase Free
-- Dán toàn bộ nội dung này vào: SQL Editor -> New Query -> Run
-- ============================================================

-- 1. Bảng cấu hình toàn trường (đúng 1 dòng id = 1)
CREATE TABLE IF NOT EXISTS public.app_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  morning_start text NOT NULL DEFAULT '06:50',
  morning_end text NOT NULL DEFAULT '09:00',
  afternoon_start text NOT NULL DEFAULT '12:30',
  afternoon_end text NOT NULL DEFAULT '15:25',
  points_per_cup integer NOT NULL DEFAULT 1 CHECK (points_per_cup >= 1),
  dup_threshold integer NOT NULL DEFAULT 10 CHECK (dup_threshold BETWEEN 0 AND 64),
  admin_pin text NOT NULL DEFAULT '1234'
);

-- 2. Bảng danh sách lớp
CREATE TABLE IF NOT EXISTS public.classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  max_students integer NOT NULL DEFAULT 45 CHECK (max_students BETWEEN 1 AND 200)
);

-- 3. Bảng lượt nộp bình nước (KHÔNG lưu ảnh gốc, chỉ lưu đặc trưng JSONB)
CREATE TABLE IF NOT EXISTS public.submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  session text NOT NULL CHECK (session IN ('morning', 'afternoon')),
  features jsonb NOT NULL,
  is_duplicate_flag boolean NOT NULL DEFAULT false,
  is_over_quota_flag boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Chỉ mục tối ưu truy vấn kiểm tra trùng đúng (class_id + work_date + session)
CREATE INDEX IF NOT EXISTS idx_submissions_class_date_session
  ON public.submissions (class_id, work_date, session);

-- 4. Khởi tạo dòng cấu hình mặc định (đổi admin_pin theo ý trường)
INSERT INTO public.app_settings (
  id, morning_start, morning_end, afternoon_start, afternoon_end,
  points_per_cup, dup_threshold, admin_pin
)
VALUES (1, '06:50', '09:00', '12:30', '15:25', 1, 10, '1234')
ON CONFLICT (id) DO NOTHING;

-- 5. Dữ liệu lớp mẫu (có thể xóa/sửa trong trang Quản lý)
INSERT INTO public.classes (name, max_students)
VALUES
  ('6A1', 42),
  ('6A2', 42),
  ('7A1', 45),
  ('8A1', 45),
  ('9A1', 44)
ON CONFLICT (name) DO NOTHING;

-- 6. Bật RLS (Row Level Security) và cấp quyền cho anon key (tĩnh trên GitHub Pages)
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;

-- app_settings: đọc và cập nhật dòng id=1 (bảo vệ UI bằng PIN)
DROP POLICY IF EXISTS "allow_read_settings" ON public.app_settings;
CREATE POLICY "allow_read_settings" ON public.app_settings
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "allow_update_settings" ON public.app_settings;
CREATE POLICY "allow_update_settings" ON public.app_settings
  FOR UPDATE TO anon, authenticated USING (id = 1) WITH CHECK (id = 1);

-- classes: đọc, thêm, sửa, xóa lớp
DROP POLICY IF EXISTS "allow_read_classes" ON public.classes;
CREATE POLICY "allow_read_classes" ON public.classes
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "allow_manage_classes" ON public.classes;
CREATE POLICY "allow_manage_classes" ON public.classes
  FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

-- submissions: học sinh đọc để so trùng trong ca & thêm mới; quản lý cập nhật trạng thái duyệt
DROP POLICY IF EXISTS "allow_read_submissions" ON public.submissions;
CREATE POLICY "allow_read_submissions" ON public.submissions
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "allow_insert_submissions" ON public.submissions;
CREATE POLICY "allow_insert_submissions" ON public.submissions
  FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "allow_update_submissions" ON public.submissions;
CREATE POLICY "allow_update_submissions" ON public.submissions
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "allow_delete_submissions" ON public.submissions;
CREATE POLICY "allow_delete_submissions" ON public.submissions
  FOR DELETE TO anon, authenticated USING (true);

-- Làm mới schema cache của PostgREST ngay lập tức
NOTIFY pgrst, 'reload schema';
