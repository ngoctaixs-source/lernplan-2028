-- =====================================================================
-- LERNPLAN 2028 v3.0 (CHỐT CUỐI THI GIỮA KỲ 10/02 & TỐT NGHIỆP 2028)
-- An toàn 100% — KHÔNG xóa hay ảnh hưởng bất kỳ bài học cũ nào!
-- Copy toàn bộ file này dán vào Supabase -> SQL Editor -> bấm Run (1 lần duy nhất)
-- =====================================================================

-- 1. Thêm cột nhẹ source_files vào bảng lessons (hiển thị nhãn file OneNote/PDF 0ms không cần tải ảnh!)
alter table public.lessons
  add column if not exists source_files jsonb default '[]'::jsonb;

-- 2. Đảm bảo bảng user_ai_chats tồn tại để đồng bộ lịch sử Gia sư AI giữa Mac & iPhone
create table if not exists public.user_ai_chats (
  user_id uuid references auth.users(id) on delete cascade not null,
  context_key text not null,
  context_type text default 'section',
  title text default '',
  messages jsonb default '[]'::jsonb,
  updated_at timestamptz default now(),
  primary key (user_id, context_key)
);

-- 3. Bảng theo dõi trạng thái từng bài học (Chưa học / Đang học / Đã nắm vững) cho lộ trình 10/02
create table if not exists public.user_lesson_progress (
  user_id uuid references auth.users(id) on delete cascade not null,
  lesson_id uuid references public.lessons(id) on delete cascade not null,
  status text not null default 'not_started' check (status in ('not_started', 'in_progress', 'completed')),
  updated_at timestamptz default now(),
  primary key (user_id, lesson_id)
);

-- 4. Bảng lưu lịch sử điểm Phòng thi thử (Altklausuren & Đề trộn giữa kỳ)
create table if not exists public.user_mock_exam_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  exam_id uuid references public.mock_exams(id) on delete set null,
  exam_title text not null default '',
  score_percent int not null default 0,
  earned_points real default 0,
  total_points real default 0,
  details jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);

-- 5. Bật Row Level Security (RLS) cho các bảng mới
alter table public.user_ai_chats enable row level security;
alter table public.user_lesson_progress enable row level security;
alter table public.user_mock_exam_attempts enable row level security;

drop policy if exists "User own ai chats" on public.user_ai_chats;
create policy "User own ai chats" on public.user_ai_chats
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "User own lesson progress" on public.user_lesson_progress;
create policy "User own lesson progress" on public.user_lesson_progress
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "User own mock exam attempts" on public.user_mock_exam_attempts;
create policy "User own mock exam attempts" on public.user_mock_exam_attempts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 6. VÁ LỖ HỔNG BẢO MẬT RLS trên bảng dictionary_cache
-- Trước đây bất kỳ ai không đăng nhập đều có thể xóa/sửa bảng này; giờ chỉ tài khoản đăng nhập được thêm/cập nhật, chỉ Admin được xóa!
drop policy if exists "Public write dictionary_cache" on public.dictionary_cache;
drop policy if exists "Auth insert dictionary_cache" on public.dictionary_cache;
drop policy if exists "Auth update dictionary_cache" on public.dictionary_cache;
drop policy if exists "Admin delete dictionary_cache" on public.dictionary_cache;

create policy "Auth insert dictionary_cache" on public.dictionary_cache
  for insert with check (auth.role() = 'authenticated');
create policy "Auth update dictionary_cache" on public.dictionary_cache
  for update using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
create policy "Admin delete dictionary_cache" on public.dictionary_cache
  for delete using (public.is_admin());

-- 7. Cấp quyền truy cập chuẩn cho authenticated
grant select, insert, update, delete on public.user_ai_chats, public.user_lesson_progress, public.user_mock_exam_attempts to authenticated;
revoke insert, update, delete on public.dictionary_cache from anon;
grant select, insert, update on public.dictionary_cache to authenticated;
grant delete on public.dictionary_cache to authenticated;

-- 8. Chỉ mục tăng tốc truy vấn cho quy mô 400–500 bài học & hàng nghìn Flashcards/Câu hỏi
create index if not exists idx_lessons_subject on public.lessons(subject_id, sort_order);
create index if not exists idx_sections_lesson on public.lesson_sections(lesson_id, sort_order);
create index if not exists idx_vocab_lesson on public.vocabularies(lesson_id);
create index if not exists idx_vocab_subject on public.vocabularies(subject_id);
create index if not exists idx_flashcards_lesson on public.flashcards(lesson_id);
create index if not exists idx_flashcards_subject on public.flashcards(subject_id);
create index if not exists idx_quiz_lesson on public.quiz_questions(lesson_id, sort_order);
create index if not exists idx_exam_q_exam on public.mock_exam_questions(exam_id, sort_order);
create index if not exists idx_wrong_user_resolved on public.user_wrong_questions(user_id, resolved);
create index if not exists idx_mock_attempts_user on public.user_mock_exam_attempts(user_id, created_at desc);
