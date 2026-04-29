import fs from 'fs';
import path from 'path';

function findFiles(dir, ext, fileList = []) {
  try {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      const filePath = path.join(dir, file);
      if (fs.statSync(filePath).isDirectory()) {
         if (!filePath.includes('node_modules') && !filePath.includes('.git')) {
            findFiles(filePath, ext, fileList);
         }
      } else if (file.endsWith(ext)) {
        fileList.push(filePath);
      }
    }
  } catch (err) {}
  return fileList;
}

const res = findFiles('/workspace', '.pdf');
const res2 = findFiles('/app', '.pdf');
const res3 = findFiles('/tmp', '.pdf');

console.log('PDFs:', res, res2, res3);
