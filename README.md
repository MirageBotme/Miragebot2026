# Mirage Discord Bot

Node.js Discord bot ใช้ slash command `/setup` สำหรับ Verify, ห้อง dnth และ embed สถานะ

## ติดตั้งและตั้งค่า

1. ใช้ Node.js 20 ขึ้นไป แล้วรัน `npm install`
2. คัดลอก `.env.example` เป็น `.env` แล้วใส่ `DISCORD_TOKEN` และ `CLIENT_ID` ห้ามแชร์หรือ commit token
3. ใน Discord Developer Portal เปิด **Message Content Intent** (จำเป็นสำหรับ dnth)
4. เชิญบอทพร้อมสิทธิ์ View Channels, Send Messages, Embed Links, Use Slash Commands, Ban Members และ Manage Roles; วาง role บอทไว้เหนือ role `Verified`
5. รัน `npm start`

ตั้ง `GUILD_ID` ใน `.env` เพื่อให้ slash commands ใช้ได้ทันทีในเซิร์ฟเวอร์ทดสอบ; เว้นว่างเพื่อ sync เป็น global (Discord อาจใช้เวลาสักพักกว่าคำสั่งจะแสดง)

## คำสั่ง

- `/setup verify channel:#ห้อง` วางปุ่ม Verify รับ Discord ID และ Steam name; มอบ role `Verified` เมื่อ ID ตรงกับบัญชีที่กดปุ่ม
- `/setup verifypp channel:#ห้อง` ตั้งห้องรับ embed แสดง Discord, Steam name และสถานะ `Verified` หรือ `Not Verified`
- `/setup dnth channel:#ห้อง` แบนถาวรทันทีเมื่อสมาชิกส่งข้อความในห้องที่ตั้งไว้ ข้อความจากบอทถูกยกเว้น
- `/setup serverst channel:#ห้อง` วาง embed เวอร์ชัน Launcher และสถานะ Server

ทุกคำสั่ง setup จำกัดผู้ดูแลเซิร์ฟเวอร์ บอทต้องมี Ban Members และ role สูงกว่าสมาชิกที่จะถูกแบน

## การเชื่อม Mirage ADMIN และการใช้ API

บอทอ่านไฟล์ `%LOCALAPPDATA%\HSH SovereignSoul\launcher-update-local\latest.json` และ `%LOCALAPPDATA%\HSH SovereignSoul\server-status.json` จากเครื่องเดียวกับที่รันบอทและ Mirage ADMIN. ใน Mirage ADMIN เลือก Open/Closed แล้วกดบันทึก; การ publish launcher จะอัปเดตเวอร์ชันใน embed เช่นกัน

บอทเปิด Discord Gateway connection เดียว ไม่ polling Discord หรือเรียก HTTP API ภายนอกเป็นระยะ Slash commands sync ตอนเริ่มบอทเท่านั้น และจะแก้ status embed เมื่อไฟล์สถานะ/เวอร์ชันเปลี่ยน มี HTTP health endpoint ที่ `/healthz` (และ `/`) สำหรับ Render เท่านั้น

เพื่ออ่าน Mirage ADMIN บอทต้องรันบนเครื่อง Windows เดียวกันกับแอป. Render ไม่เห็นไฟล์ในเครื่อง Windows; เมื่อติดตั้งบอทบน Render สถานะจะไม่มีข้อมูลจาก Mirage ADMIN จนกว่าจะเพิ่มช่องทางส่งข้อมูลจาก ADMIN ไปยัง API ที่ Render เข้าถึงได้ ส่วนการคง Discord Gateway ให้ทำงานตลอดต้องใช้ service ที่ไม่ sleep; โค้ดนี้ไม่มี keep-alive polling หรือ request loop

ข้อมูล channel/message IDs เก็บใน `bot-data/settings.json` ซึ่งอยู่ใน `.gitignore`
