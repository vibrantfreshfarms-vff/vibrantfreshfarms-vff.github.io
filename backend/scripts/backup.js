require('dotenv').config();
const path=require('node:path');
const fs=require('node:fs');
const Database=require('better-sqlite3');
(async()=>{
  const dbFile=path.resolve(process.env.DB_PATH||'./data/vff-tracker.sqlite');
  if(!fs.existsSync(dbFile))throw new Error(`Database not found: ${dbFile}`);
  const targetArg=process.argv[2];
  if(!targetArg)throw new Error('Usage: node scripts/backup.js <destination-file-or-directory>');
  let target=path.resolve(targetArg);
  if(fs.existsSync(target)&&fs.statSync(target).isDirectory()){
    const stamp=new Date().toISOString().replace(/[:.]/g,'-');target=path.join(target,`vff-tracker-${stamp}.sqlite`);
  } else if(targetArg.endsWith(path.sep)||targetArg.endsWith('/')||targetArg.endsWith('\\')){
    fs.mkdirSync(target,{recursive:true});const stamp=new Date().toISOString().replace(/[:.]/g,'-');target=path.join(target,`vff-tracker-${stamp}.sqlite`);
  }
  fs.mkdirSync(path.dirname(target),{recursive:true});
  if(path.resolve(target)===dbFile)throw new Error('Backup destination must differ from the live database.');
  const db=new Database(dbFile,{readonly:true,fileMustExist:true});
  try{await db.backup(target);console.log(`Backup written: ${target}`);}finally{db.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
