// Isolated UI preview: synthetic users, in-memory DB, loopback only. Never production data.
process.env.DB_FILE=':memory:';
const path=require('path'),express=require('express');
const db=require('../config/database'),Team=require('../models/Team'),Incident=require('../models/Incident');
const Service=require('../services/incidentService');
const users=['Đội trưởng thử nghiệm','BTC thử nghiệm'].map((name,i)=>{
  const id=db.prepare('INSERT INTO users(email,password_hash,role,full_name,student_id) VALUES(?,?,?,?,?)')
    .run(`preview${i}@example.test`,'preview',i?'admin':'contestant',name,'PREVIEW'+i).lastInsertRowid;
  return db.prepare('SELECT * FROM users WHERE id=?').get(id);
});
const team=Team.findById(Team.createForCaptain(users[0],{name:'Đội thử nghiệm',school:'',phone:''}));
const id=Incident.create(team,users[0],{title:'Nộp cờ báo lỗi 503 tại bài IDOR',description:'Đội thử nghiệm không thể nộp cờ từ lúc 14:35. Khi nhấn nộp, website báo bộ nhận flag chưa kết nối được. Đội đã tải lại trang và thử lại một lần.',category:'flag',impact:'blocked',service:'Full Rounds Web / IDOR',detected_at:new Date().toISOString()},
  {available:true,round:1,tick:3,phase:'running',competition_ref:null});
Incident.comment(id,users[1],'BTC đã tiếp nhận và đang kiểm tra kết nối tới bộ nhận cờ.',false);
Service.context=async()=>({available:false,competition_ref:null});
const app=express();app.set('views',path.join(__dirname,'../views'));app.set('view engine','ejs');app.set('layout','layouts/main');
app.use(express.static(path.join(__dirname,'../public')));app.use(express.urlencoded({extended:false}));app.use(express.json());
app.use((req,res,next)=>{
 req.cookies={};req.session={csrfToken:'preview-csrf',userId:(req.path.startsWith('/admin')?users[1]:users[0]).id};next();
});
app.use(require('../middlewares/i18n'));app.use(require('../middlewares/locals'));app.use(require('../middlewares/incidentForm'));app.use(require('../middlewares/csrf'));app.use(require('express-ejs-layouts'));
app.use('/team',require('../routes/team'));app.use('/admin',require('../routes/admin'));
app.listen(3910,'127.0.0.1',()=>console.log('Isolated preview: http://127.0.0.1:3910/team/incidents'));
