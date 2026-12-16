// Copy the files the browser loads, listed in site.txt, into dist/ for a
// static host. serve.py serves the same list in development.
import {cpSync,globSync,readFileSync,rmSync} from 'node:fs'

const patterns=readFileSync('site.txt','utf8').split('\n').filter(Boolean)
rmSync('dist',{recursive:true,force:true})
for(const file of patterns.flatMap(p=>globSync(p)))cpSync(file,`dist/${file}`)
