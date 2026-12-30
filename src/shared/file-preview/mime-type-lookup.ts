// Extension-to-MIME lookup table derived from mime-types@3.0.2 / mime-db@1.54.0 (MIT, see resources/licenses/mime-db/LICENSE).
// Grouped by common type prefix and parsed lazily into a typed Map so standalone bundles avoid the ~204 KB JSON database.

const MIME_PREFIX_BUCKETS: readonly (readonly [string, string])[] = [
  [
    'application/vnd.',
    '1000minds.decision-model+xml:1km;3gpp.pic-bw-large:plb;3gpp.pic-bw-small:psb;3gpp.pic-bw-var:pvb;3gpp2.tcap:' +
      'tcap;3m.post-it-notes:pwn;accpac.simply.aso:aso;accpac.simply.imp:imp;acucobol:acu;acucorp:atc,acutc;adobe.a' +
      'ir-application-installer-package+zip:air;adobe.formscentral.fcdt:fcdt;adobe.fxp:fxp,fxpl;adobe.xdp+xml:xdp;a' +
      'ge:age;ahead.space:ahead;airzip.filesecure.azf:azf;airzip.filesecure.azs:azs;amazon.ebook:azw;americandynami' +
      'cs.acc:acc;amiga.ami:ami;android.package-archive:apk;anser-web-certificate-issue-initiation:cii;anser-web-fu' +
      'nds-transfer-initiation:fti;antix.game-component:atx;apple.installer+xml:mpkg;apple.keynote:key;apple.mpegur' +
      'l:m3u8;apple.numbers:numbers;apple.pages:pages;apple.pkpass:pkpass;aristanetworks.swi:swi;astraea-software.i' +
      'ota:iota;audiograph:aep;autodesk.fbx:fbx;balsamiq.bmml+xml:bmml;blueice.multipass:mpm;bmi:bmi;businessobject' +
      's:rep;chemdraw+xml:cdxml;chipnuts.karaoke-mmd:mmd;cinderella:cdy;citationstyles.style+xml:csl;claymore:cla;c' +
      'loanto.rp9:rp9;clonk.c4group:c4g,c4d,c4f,c4p,c4u;cluetrust.cartomobile-config:c11amc;cluetrust.cartomobile-c' +
      'onfig-pkg:c11amz;commonspace:csp;contact.cmsg:cdbcmsg;cosmocaller:cmc;crick.clicker:clkx;crick.clicker.keybo' +
      'ard:clkk;crick.clicker.palette:clkp;crick.clicker.template:clkt;crick.clicker.wordbank:clkw;criticaltools.wb' +
      's+xml:wbs;ctc-posml:pml;cups-ppd:ppd;curl.car:car;curl.pcurl:pcurl;dart:dart;data-vision.rdz:rdz;dbf:dbf;dcm' +
      'p+xml:dcmp;dece.data:uvf,uvvf,uvd,uvvd;dece.ttml+xml:uvt,uvvt;dece.unspecified:uvx,uvvx;dece.zip:uvz,uvvz;de' +
      'novo.fcselayout-link:fe_launch;dna:dna;dolby.mlp:mlp;dpgraph:dpg;dreamfactory:dfac;ds-keypoint:kpxx;dvb.ait:' +
      'ait;dvb.service:svc;dynageo:geo;ecowin.chart:mag;enliven:nml;epson.esf:esf;epson.msf:msf;epson.quickanime:qa' +
      'm;epson.salt:slt;epson.ssf:ssf;eszigno3+xml:es3,et3;ezpix-album:ez2;ezpix-package:ez3;fdsn.mseed:mseed;fdsn.' +
      'seed:seed,dataless;flographit:gph;fluxtime.clip:ftc;framemaker:fm,frame,maker,book;frogans.fnc:fnc;frogans.l' +
      'tf:ltf;fsc.weblaunch:fsc;fujitsu.oasys:oas;fujitsu.oasys2:oa2;fujitsu.oasys3:oa3;fujitsu.oasysgp:fg5;fujitsu' +
      '.oasysprs:bh2;fujixerox.ddd:ddd;fujixerox.docuworks:xdw;fujixerox.docuworks.binder:xbd;fuzzysheet:fzs;genoma' +
      'tix.tuxedo:txd;geogebra.file:ggb;geogebra.slides:ggs;geogebra.tool:ggt;geometry-explorer:gex,gre;geonext:gxt' +
      ';geoplan:g2w;geospace:g3w;gmx:gmx;google-apps.document:gdoc;google-apps.drawing:gdraw;google-apps.form:gform' +
      ';google-apps.jam:gjam;google-apps.map:gmap;google-apps.presentation:gslides;google-apps.script:gscript;googl' +
      'e-apps.site:gsite;google-apps.spreadsheet:gsheet;google-earth.kml+xml:kml;google-earth.kmz:kmz;gov.sk.xmldat' +
      'acontainer+xml:xdcf;grafeq:gqf,gqs;groove-account:gac;groove-help:ghf;groove-identity-message:gim;groove-inj' +
      'ector:grv;groove-tool-message:gtm;groove-tool-template:tpl;groove-vcard:vcg;hal+xml:hal;handheld-entertainme' +
      'nt+xml:zmm;hbci:hbci;hhe.lesson-player:les;hp-hpgl:hpgl;hp-hpid:hpid;hp-hps:hps;hp-jlyt:jlt;hp-pcl:pcl;hp-pc' +
      'lxl:pclxl;hydrostatix.sof-data:sfd-hdstx;ibm.minipay:mpy;ibm.modcap:afp,listafp,list3820;ibm.rights-manageme' +
      'nt:irm;ibm.secure-container:sc;iccprofile:icc,icm;igloader:igl;immervision-ivp:ivp;immervision-ivu:ivu;insor' +
      's.igm:igm;intercon.formnet:xpw,xpx;intergeo:i2g;intu.qbo:qbo;intu.qfx:qfx;ipunplugged.rcprofile:rcprofile;ir' +
      'epository.package+xml:irp;is-xpr:xpr;isac.fcs:fcs;jam:jam;jcp.javame.midlet-rms:rms;jisp:jisp;joost.joda-arc' +
      'hive:joda;kahootz:ktz,ktr;kde.karbon:karbon;kde.kchart:chrt;kde.kformula:kfo;kde.kivio:flw;kde.kontour:kon;k' +
      'de.kpresenter:kpr,kpt;kde.kspread:ksp;kde.kword:kwd,kwt;kenameaapp:htke;kidspiration:kia;kinar:kne,knp;koan:' +
      'skp,skd,skt,skm;kodak-descriptor:sse;las.las+xml:lasxml;llamagraphics.life-balance.desktop:lbd;llamagraphics' +
      '.life-balance.exchange+xml:lbe;lotus-1-2-3:123;lotus-approach:apr;lotus-freelance:pre;lotus-notes:nsf;lotus-' +
      'organizer:org;lotus-screencam:scm;lotus-wordpro:lwp;macports.portpkg:portpkg;mapbox-vector-tile:mvt;mcd:mcd;' +
      'medcalcdata:mc1;mediastation.cdkey:cdkey;mfer:mwf;mfmp:mfm;micrografx.flo:flo;micrografx.igx:igx;mif:mif;mob' +
      'ius.daf:daf;mobius.dis:dis;mobius.mbk:mbk;mobius.mqy:mqy;mobius.msl:msl;mobius.plc:plc;mobius.txf:txf;mophun' +
      '.application:mpn;mophun.certificate:mpc;mozilla.xul+xml:xul;ms-artgalry:cil;ms-cab-compressed:cab;ms-excel:x' +
      'ls,xlm,xla,xlc,xlt,xlw;ms-excel.addin.macroenabled.12:xlam;ms-excel.sheet.binary.macroenabled.12:xlsb;ms-exc' +
      'el.sheet.macroenabled.12:xlsm;ms-excel.template.macroenabled.12:xltm;ms-fontobject:eot;ms-htmlhelp:chm;ms-im' +
      's:ims;ms-lrm:lrm;ms-officetheme:thmx;ms-outlook:msg;ms-pki.seccat:cat;ms-powerpoint:ppt,pps,pot;ms-powerpoin' +
      't.addin.macroenabled.12:ppam;ms-powerpoint.presentation.macroenabled.12:pptm;ms-powerpoint.slide.macroenable' +
      'd.12:sldm;ms-powerpoint.slideshow.macroenabled.12:ppsm;ms-powerpoint.template.macroenabled.12:potm;ms-projec' +
      't:mpt;ms-visio.viewer:vdx;ms-word.document.macroenabled.12:docm;ms-word.template.macroenabled.12:dotm;ms-wor' +
      'ks:wps,wks,wcm,wdb;ms-wpl:wpl;ms-xpsdocument:xps;mseq:mseq;musician:mus;muvee.style:msty;mynfc:taglet;nato.b' +
      'indingdataobject+xml:bdo;neurolanguage.nlu:nlu;nitf:ntf,nitf;noblenet-directory:nnd;noblenet-sealer:nns;nobl' +
      'enet-web:nnw;nokia.n-gage.data:ngdat;nokia.n-gage.symbian.install:n-gage;nokia.radio-preset:rpst;nokia.radio' +
      '-presets:rpss;novadigm.edm:edm;novadigm.edx:edx;novadigm.ext:ext;oasis.opendocument.chart:odc;oasis.opendocu' +
      'ment.chart-template:otc;oasis.opendocument.database:odb;oasis.opendocument.formula:odf;oasis.opendocument.fo' +
      'rmula-template:odft;oasis.opendocument.graphics:odg;oasis.opendocument.graphics-template:otg;oasis.opendocum' +
      'ent.image:odi;oasis.opendocument.image-template:oti;oasis.opendocument.presentation:odp;oasis.opendocument.p' +
      'resentation-template:otp;oasis.opendocument.spreadsheet:ods;oasis.opendocument.spreadsheet-template:ots;oasi' +
      's.opendocument.text:odt;oasis.opendocument.text-master:odm;oasis.opendocument.text-template:ott;oasis.opendo' +
      'cument.text-web:oth;olpc-sugar:xo;oma.dd2+xml:dd2;openblox.game+xml:obgx;openofficeorg.extension:oxt;openstr' +
      'eetmap.data+xml:osm;openxmlformats-officedocument.presentationml.presentation:pptx;openxmlformats-officedocu' +
      'ment.presentationml.slide:sldx;openxmlformats-officedocument.presentationml.slideshow:ppsx;openxmlformats-of' +
      'ficedocument.presentationml.template:potx;openxmlformats-officedocument.spreadsheetml.sheet:xlsx;openxmlform' +
      'ats-officedocument.spreadsheetml.template:xltx;openxmlformats-officedocument.wordprocessingml.document:docx;' +
      'openxmlformats-officedocument.wordprocessingml.template:dotx;osgeo.mapguide.package:mgp;osgi.dp:dp;osgi.subs' +
      'ystem:esa;palm:pdb,pqa,oprc;pawaafile:paw;pg.format:str;pg.osasli:ei6;picsel:efif;pmi.widget:wg;pocketlearn:' +
      'plf;powerbuilder6:pbd;previewsystems.box:box;procrate.brushset:brushset;procreate.brush:brush;procreate.drea' +
      'm:drm;proteus.magazine:mgz;publishare-delta-tree:qps;pvi.ptid1:ptid;pwg-xhtml-print+xml:xhtm;quark.quarkxpre' +
      'ss:qxd,qxt,qwd,qwt,qxl,qxb;rar:rar;realvnc.bed:bed;recordare.musicxml:mxl;recordare.musicxml+xml:musicxml;ri' +
      'g.cryptonote:cryptonote;rim.cod:cod;rn-realmedia:rm;rn-realmedia-vbr:rmvb;route66.link66+xml:link66;sailingt' +
      'racker.track:st;seemail:see;sema:sema;semd:semd;semf:semf;shana.informed.formdata:ifm;shana.informed.formtem' +
      'plate:itp;shana.informed.interchange:iif;shana.informed.package:ipk;simtech-mindmapper:twd,twds;smaf:mmf;sma' +
      'rt.teacher:teacher;software602.filler.form+xml:fo;solent.sdkm+xml:sdkm,sdkd;spotfire.dxp:dxp;spotfire.sfs:sf' +
      's;stardivision.calc:sdc;stardivision.draw:sda;stardivision.impress:sdd;stardivision.math:smf;stardivision.wr' +
      'iter:sdw,vor;stardivision.writer-global:sgl;stepmania.package:smzip;stepmania.stepchart:sm;sun.wadl+xml:wadl' +
      ';sun.xml.calc:sxc;sun.xml.calc.template:stc;sun.xml.draw:sxd;sun.xml.draw.template:std;sun.xml.impress:sxi;s' +
      'un.xml.impress.template:sti;sun.xml.math:sxm;sun.xml.writer:sxw;sun.xml.writer.global:sxg;sun.xml.writer.tem' +
      'plate:stw;sus-calendar:sus,susp;svd:svd;symbian.install:sis,sisx;syncml.dm+wbxml:bdm;syncml.dm+xml:xdm;syncm' +
      'l.dmddf+xml:ddf;syncml+xml:xsm;tao.intent-module-archive:tao;tcpdump.pcap:pcap,cap,dmp;tmobile-livetv:tmo;tr' +
      'id.tpt:tpt;triscape.mxs:mxs;trueapp:tra;ufdl:ufd,ufdl;uiq.theme:utz;umajin:umj;unity:unityweb;uoml+xml:uoml,' +
      'uo;vcx:vcx;visio:vsd,vst,vss,vsw,vsdx,vtx;visionary:vis;vsf:vsf;wap.wbxml:wbxml;wap.wmlc:wmlc;wap.wmlscriptc' +
      ':wmlsc;webturbo:wtb;wolfram.player:nbp;wordperfect:wpd;wqd:wqd;wt.stf:stf;xara:xar;xfdl:xfdl;yamaha.hv-dic:h' +
      'vd;yamaha.hv-script:hvs;yamaha.hv-voice:hvp;yamaha.openscoreformat:osf;yamaha.openscoreformat.osfpvg+xml:osf' +
      'pvg;yamaha.smaf-audio:saf;yamaha.smaf-phrase:spf;yellowriver-custom-menu:cmp;zul:zir,zirz;zzazz.deck+xml:zaz'
  ],
  [
    'application/x-',
    '7z-compressed:7z;abiword:abw;ace-compressed:ace;apple-diskimage:dmg;arj:arj;authorware-bin:aab,x32,u32,vox;a' +
      'uthorware-map:aam;authorware-seg:aas;bcpio:bcpio;bittorrent:torrent;blender:blend;blorb:blb,blorb;bzip:bz;bz' +
      'ip2:bz2,boz;cbr:cbr,cba,cbt,cbz,cb7;cdlink:vcd;cfs-compressed:cfs;chat:chat;chess-pgn:pgn;chrome-extension:c' +
      'rx;cocoa:cco;conference:nsc;cpio:cpio;csh:csh;debian-package:deb,udeb;dgc-compressed:dgc;director:dir,dcr,dx' +
      'r,cst,cct,cxt,w3d,fgd,swa;doom:wad;dtbncx+xml:ncx;dtbook+xml:dtb;dtbresource+xml:res;dvi:dvi;envoy:evy;eva:e' +
      'va;font-bdf:bdf;font-ghostscript:gsf;font-linux-psf:psf;font-pcf:pcf;font-snf:snf;font-type1:pfa,pfb,pfm,afm' +
      ';freearc:arc;futuresplash:spl;gca-compressed:gca;glulx:ulx;gnumeric:gnumeric;gramps-xml:gramps;gtar:gtar;hdf' +
      ':hdf;httpd-php:php;install-instructions:install;ipynb+json:ipynb;iso9660-image:iso;java-archive-diff:jardiff' +
      ';java-jnlp-file:jnlp;keepass2:kdbx;latex:latex;lua-bytecode:luac;lzh-compressed:lzh,lha;makeself:run;mie:mie' +
      ';mobipocket-ebook:mobi;ms-application:application;ms-shortcut:lnk;ms-wmd:wmd;ms-wmz:wmz;ms-xbap:xbap;msacces' +
      's:mdb;msbinder:obd;mscardfile:crd;msclip:clp;msdos-program:exe;msdownload:dll,msi,com,bat;msmediaview:mvb,m1' +
      '3,m14;msmetafile:emz;msmoney:mny;mspublisher:pub;msschedule:scd;msterminal:trm;mswrite:wri;netcdf:nc,cdf;ns-' +
      'proxy-autoconfig:pac;nzb:nzb;perl:pl,pm;pkcs12:p12,pfx;pkcs7-certificates:p7b,spc;pkcs7-certreqresp:p7r;redh' +
      'at-package-manager:rpm;research-info-systems:ris;sea:sea;sh:sh;shar:shar;shockwave-flash:swf;silverlight-app' +
      ':xap;stuffit:sit;stuffitx:sitx;subrip:srt;sv4cpio:sv4cpio;sv4crc:sv4crc;t3vm-image:t3;tads:gam;tar:tar;tcl:t' +
      'cl,tk;tex:tex;tex-tfm:tfm;texinfo:texinfo,texi;ustar:ustar;virtualbox-hdd:hdd;virtualbox-ova:ova;virtualbox-' +
      'ovf:ovf;virtualbox-vbox:vbox;virtualbox-vbox-extpack:vbox-extpack;virtualbox-vdi:vdi;virtualbox-vhd:vhd;virt' +
      'ualbox-vmdk:vmdk;wais-source:src;web-app-manifest+json:webapp;x509-ca-cert:der,crt,pem;xfig:fig;xpinstall:xp' +
      'i;xz:xz;zmachine:z1,z2,z3,z4,z5,z6,z7,z8'
  ],
  [
    'application/',
    'andrew-inset:ez;appinstaller:appinstaller;applixware:aw;appx:appx;appxbundle:appxbundle;atom+xml:atom;atomca' +
      't+xml:atomcat;atomdeleted+xml:atomdeleted;atomsvc+xml:atomsvc;atsc-dwd+xml:dwd;atsc-held+xml:held;atsc-rsat+' +
      'xml:rsat;automationml-aml+xml:aml;automationml-amlx+zip:amlx;bdoc:bdoc;calendar+xml:xcs;ccxml+xml:ccxml;cdfx' +
      '+xml:cdfx;cdmi-capability:cdmia;cdmi-container:cdmic;cdmi-domain:cdmid;cdmi-object:cdmio;cdmi-queue:cdmiq;cp' +
      'l+xml:cpl;cu-seeme:cu;cwl:cwl;dash-patch+xml:mpp;dash+xml:mpd;davmount+xml:davmount;dicom:dcm;docbook+xml:db' +
      'k;dssc+der:dssc;dssc+xml:xdssc;ecmascript:ecma;emma+xml:emma;emotionml+xml:emotionml;epub+zip:epub;exi:exi;e' +
      'xpress:exp;fdf:fdf;fdt+xml:fdt;font-tdpfr:pfr;geo+json:geojson;gml+xml:gml;gpx+xml:gpx;gxf:gxf;gzip:gz;hjson' +
      ':hjson;hyperstudio:stk;inkml+xml:ink,inkml;ipfix:ipfix;its+xml:its;java-archive:jar,war,ear;java-serialized-' +
      'object:ser;java-vm:class;json:json,map;json5:json5;jsonml+json:jsonml;ld+json:jsonld;lgr+xml:lgr;lost+xml:lo' +
      'stxml;mac-binhex40:hqx;mac-compactpro:cpt;mads+xml:mads;manifest+json:webmanifest;marc:mrc;marcxml+xml:mrcx;' +
      'mathematica:ma,nb,mb;mathml+xml:mathml;mbox:mbox;media-policy-dataset+xml:mpf;mediaservercontrol+xml:mscml;m' +
      'etalink+xml:metalink;metalink4+xml:meta4;mets+xml:mets;mmt-aei+xml:maei;mmt-usd+xml:musd;mods+xml:mods;mp21:' +
      'm21,mp21;mp4:mp4s,m4p;msix:msix;msixbundle:msixbundle;msword:doc,dot;mxf:mxf;n-quads:nq;n-triples:nt;node:cj' +
      's;octet-stream:bin,dms,lrf,mar,so,dist,distz,pkg,bpk,dump,elc,deploy,img,msp,msm,buffer;oda:oda;oebps-packag' +
      'e+xml:opf;ogg:ogx;omdoc+xml:omdoc;onenote:onetoc,onetoc2,onetmp,onepkg,one,onea;oxps:oxps;p2p-overlay+xml:re' +
      'lo;patch-ops-error+xml:xer;pdf:pdf;pgp-encrypted:pgp;pgp-keys:asc;pgp-signature:sig;pics-rules:prf;pkcs10:p1' +
      '0;pkcs7-mime:p7m,p7c;pkcs7-signature:p7s;pkcs8:p8;pkix-attr-cert:ac;pkix-cert:cer;pkix-crl:crl;pkix-pkipath:' +
      'pkipath;pkixcmp:pki;pls+xml:pls;postscript:ai,eps,ps;provenance+xml:provx;prs.cww:cww;prs.xsf+xml:xsf;pskc+x' +
      'ml:pskcxml;raml+yaml:raml;rdf+xml:rdf,owl;reginfo+xml:rif;relax-ng-compact-syntax:rnc;resource-lists-diff+xm' +
      'l:rld;resource-lists+xml:rl;rls-services+xml:rs;route-apd+xml:rapd;route-s-tsid+xml:sls;route-usd+xml:rusd;r' +
      'pki-ghostbusters:gbr;rpki-manifest:mft;rpki-roa:roa;rsd+xml:rsd;rss+xml:rss;rtf:rtf;sbml+xml:sbml;scvp-cv-re' +
      'quest:scq;scvp-cv-response:scs;scvp-vp-request:spq;scvp-vp-response:spp;sdp:sdp;senml+xml:senmlx;sensml+xml:' +
      'sensmlx;set-payment-initiation:setpay;set-registration-initiation:setreg;shf+xml:shf;sieve:siv,sieve;smil+xm' +
      'l:smi,smil;sparql-query:rq;sparql-results+xml:srx;sql:sql;srgs:gram;srgs+xml:grxml;sru+xml:sru;ssdl+xml:ssdl' +
      ';ssml+xml:ssml;swid+xml:swidtag;tei+xml:tei,teicorpus;thraud+xml:tfi;timestamped-data:tsd;toml:toml;trig:tri' +
      'g;ttml+xml:ttml;ubjson:ubj;urc-ressheet+xml:rsheet;urc-targetdesc+xml:td;voicexml+xml:vxml;wasm:wasm;watcher' +
      'info+xml:wif;widget:wgt;winhlp:hlp;wsdl+xml:wsdl;wspolicy+xml:wspolicy;xaml+xml:xaml;xcap-att+xml:xav;xcap-c' +
      'aps+xml:xca;xcap-diff+xml:xdf;xcap-el+xml:xel;xcap-ns+xml:xns;xenc+xml:xenc;xfdf:xfdf;xhtml+xml:xhtml,xht;xl' +
      'iff+xml:xlf;xml:xml,xsl,xsd,rng;xml-dtd:dtd;xop+xml:xop;xproc+xml:xpl;xslt+xml:xslt;xspf+xml:xspf;xv+xml:mxm' +
      'l,xhvml,xvml,xvm;yang:yang;yin+xml:yin;zip:zip;zip+dotlottie:lottie'
  ],
  [
    'audio/',
    'aac:adts,aac;adpcm:adp;amr:amr;basic:au,snd;midi:mid,midi,kar,rmi;mobile-xmf:mxmf;mp4:m4a,mp4a,m4b;mpeg:mp3,' +
      'mpga,mp2,mp2a,m2a,m3a;ogg:oga,ogg,spx,opus;s3m:s3m;silk:sil;vnd.dece.audio:uva,uvva;vnd.digital-winds:eol;vn' +
      'd.dra:dra;vnd.dts:dts;vnd.dts.hd:dtshd;vnd.lucent.voice:lvp;vnd.ms-playready.media.pya:pya;vnd.nuera.ecelp48' +
      '00:ecelp4800;vnd.nuera.ecelp7470:ecelp7470;vnd.nuera.ecelp9600:ecelp9600;vnd.rip:rip;wav:wav;webm:weba;x-aif' +
      'f:aif,aiff,aifc;x-caf:caf;x-flac:flac;x-matroska:mka;x-mpegurl:m3u;x-ms-wax:wax;x-ms-wma:wma;x-pn-realaudio:' +
      'ram,ra;x-pn-realaudio-plugin:rmp;xm:xm'
  ],
  ['font/', 'collection:ttc;otf:otf;ttf:ttf;woff:woff;woff2:woff2'],
  [
    'image/',
    'aces:exr;apng:apng;avci:avci;avcs:avcs;avif:avif;bmp:bmp,dib;cgm:cgm;dicom-rle:drle;dpx:dpx;emf:emf;fits:fit' +
      's;g3fax:g3;gif:gif;heic:heic;heic-sequence:heics;heif:heif;heif-sequence:heifs;hej2k:hej2;ief:ief;jaii:jaii;' +
      'jais:jais;jls:jls;jp2:jp2,jpg2;jpeg:jpg,jpeg,jpe;jph:jph;jphc:jhc;jpm:jpm,jpgm;jpx:jpx,jpf;jxl:jxl;jxr:jxr;j' +
      'xra:jxra;jxrs:jxrs;jxs:jxs;jxsc:jxsc;jxsi:jxsi;jxss:jxss;ktx:ktx;ktx2:ktx2;pjpeg:jfif;png:png;prs.btif:btif,' +
      'btf;prs.pti:pti;sgi:sgi;svg+xml:svg,svgz;t38:t38;tiff:tif,tiff;tiff-fx:tfx;vnd.adobe.photoshop:psd;vnd.airzi' +
      'p.accelerator.azv:azv;vnd.dece.graphic:uvi,uvvi,uvg,uvvg;vnd.djvu:djvu,djv;vnd.dwg:dwg;vnd.dxf:dxf;vnd.fastb' +
      'idsheet:fbs;vnd.fpx:fpx;vnd.fst:fst;vnd.fujixerox.edmics-mmr:mmr;vnd.fujixerox.edmics-rlc:rlc;vnd.microsoft.' +
      'icon:ico;vnd.ms-dds:dds;vnd.ms-modi:mdi;vnd.ms-photo:wdp;vnd.net-fpx:npx;vnd.pco.b16:b16;vnd.tencent.tap:tap' +
      ';vnd.valve.source.texture:vtf;vnd.wap.wbmp:wbmp;vnd.xiff:xif;vnd.zbrush.pcx:pcx;webp:webp;wmf:wmf;x-3ds:3ds;' +
      'x-adobe-dng:dng;x-cmu-raster:ras;x-cmx:cmx;x-freehand:fh,fhc,fh4,fh5,fh7;x-jng:jng;x-mrsid-image:sid;x-pict:' +
      'pic,pct;x-portable-anymap:pnm;x-portable-bitmap:pbm;x-portable-graymap:pgm;x-portable-pixmap:ppm;x-rgb:rgb;x' +
      '-tga:tga;x-xbitmap:xbm;x-xpixmap:xpm;x-xwindowdump:xwd'
  ],
  [
    'message/',
    'disposition-notification:disposition-notification;global:u8msg;global-delivery-status:u8dsn;global-dispositi' +
      'on-notification:u8mdn;global-headers:u8hdr;rfc822:eml,mime,mht,mhtml;vnd.wfa.wsc:wsc'
  ],
  [
    'model/',
    '3mf:3mf;gltf-binary:glb;gltf+json:gltf;iges:igs,iges;jt:jt;mesh:msh,mesh,silo;mtl:mtl;obj:obj;prc:prc;step:2' +
      '10,step,stp,stpnc,p21;step-xml+zip:stpxz;step+xml:stpx;step+zip:stpz;stl:stl;u3d:u3d;vnd.bary:bary;vnd.cld:c' +
      'ld;vnd.collada+xml:dae;vnd.dwf:dwf;vnd.gdl:gdl;vnd.gtw:gtw;vnd.opengex:ogex;vnd.parasolid.transmit.binary:x_' +
      'b;vnd.parasolid.transmit.text:x_t;vnd.pytha.pyox:pyo,pyox;vnd.sap.vds:vds;vnd.usda:usda;vnd.usdz+zip:usdz;vn' +
      'd.valve.source.compiled-map:bsp;vnd.vtu:vtu;vrml:wrl,vrml;x3d-vrml:x3dv;x3d+binary:x3dbz;x3d+fastinfoset:x3d' +
      'b;x3d+vrml:x3dvz;x3d+xml:x3d,x3dz'
  ],
  [
    'text/',
    'cache-manifest:appcache,manifest;calendar:ics,ifb;coffeescript:coffee,litcoffee;css:css;csv:csv;html:html,ht' +
      'm,shtml;jade:jade;javascript:js,mjs;jsx:jsx;less:less;markdown:md,markdown;mathml:mml;mdx:mdx;n3:n3;plain:tx' +
      't,text,conf,def,list,log,in,ini;prs.lines.tag:dsc;richtext:rtx;sgml:sgml,sgm;shex:shex;slim:slim,slm;spdx:sp' +
      'dx;stylus:stylus,styl;tab-separated-values:tsv;troff:t,tr,roff,man,me,ms;turtle:ttl;uri-list:uri,uris,urls;v' +
      'card:vcard;vnd.curl:curl;vnd.curl.dcurl:dcurl;vnd.curl.mcurl:mcurl;vnd.curl.scurl:scurl;vnd.dvb.subtitle:sub' +
      ';vnd.familysearch.gedcom:ged;vnd.fly:fly;vnd.fmi.flexstor:flx;vnd.graphviz:gv;vnd.in3d.3dml:3dml;vnd.in3d.sp' +
      'ot:spot;vnd.sun.j2me.app-descriptor:jad;vnd.wap.wml:wml;vnd.wap.wmlscript:wmls;vtt:vtt;wgsl:wgsl;x-asm:s,asm' +
      ';x-c:c,cc,cxx,cpp,h,hh,dic;x-component:htc;x-fortran:f,for,f77,f90;x-handlebars-template:hbs;x-java-source:j' +
      'ava;x-lua:lua;x-markdown:mkd;x-nfo:nfo;x-opml:opml;x-pascal:p,pas;x-processing:pde;x-sass:sass;x-scss:scss;x' +
      '-setext:etx;x-sfv:sfv;x-suse-ymp:ymp;x-uuencode:uu;x-vcalendar:vcs;x-vcard:vcf;yaml:yaml,yml'
  ],
  [
    'video/',
    '3gpp:3gpp,3gp;3gpp2:3g2;h261:h261;h263:h263;h264:h264;iso.segment:m4s;jpeg:jpgv;mj2:mj2,mjp2;mp2t:mts,ts,m2t' +
      ',m2ts;mp4:mp4,mpg4,mp4v;mpeg:mpeg,mpg,mpe,m1v,m2v;ogg:ogv;quicktime:qt,mov;vnd.dece.hd:uvh,uvvh;vnd.dece.mob' +
      'ile:uvm,uvvm;vnd.dece.pd:uvp,uvvp;vnd.dece.sd:uvs,uvvs;vnd.dece.video:uvv,uvvv;vnd.dvb.file:dvb;vnd.fvt:fvt;' +
      'vnd.mpegurl:mxu,m4u;vnd.ms-playready.media.pyv:pyv;vnd.uvvu.mp4:uvu,uvvu;vnd.vivo:viv;webm:webm;x-f4v:f4v;x-' +
      'fli:fli;x-flv:flv;x-m4v:m4v;x-matroska:mkv,mk3d,mks;x-mng:mng;x-ms-asf:asf,asx;x-ms-vob:vob;x-ms-wm:wm;x-ms-' +
      'wmv:wmv;x-ms-wmx:wmx;x-ms-wvx:wvx;x-msvideo:avi;x-sgi-movie:movie;x-smv:smv'
  ],
  [
    '',
    'chemical/x-cdx:cdx;chemical/x-cif:cif;chemical/x-cmdf:cmdf;chemical/x-cml:cml;chemical/x-csml:csml;chemical/' +
      'x-xyz:xyz;x-conference/x-cooltalk:ice'
  ]
]

let extensionToMime: Map<string, string> | null = null

function populateBucket(table: Map<string, string>, prefix: string, encoded: string): void {
  const len = encoded.length
  let pos = 0
  while (pos < len) {
    const colon = encoded.indexOf(':', pos)
    if (colon === -1) {
      break
    }
    const mime =
      prefix.length === 0 ? encoded.slice(pos, colon) : prefix + encoded.slice(pos, colon)
    const semi = encoded.indexOf(';', colon + 1)
    const entryEnd = semi === -1 ? len : semi
    let extStart = colon + 1
    while (extStart < entryEnd) {
      const comma = encoded.indexOf(',', extStart)
      const extEnd = comma !== -1 && comma < entryEnd ? comma : entryEnd
      table.set(encoded.slice(extStart, extEnd), mime)
      extStart = extEnd + 1
    }
    pos = entryEnd + 1
  }
}

function getExtensionToMimeMap(): Map<string, string> {
  if (extensionToMime !== null) {
    return extensionToMime
  }
  const table = new Map<string, string>()
  for (let i = 0; i < MIME_PREFIX_BUCKETS.length; i++) {
    const bucket = MIME_PREFIX_BUCKETS[i]!
    populateBucket(table, bucket[0], bucket[1])
  }
  extensionToMime = table
  return table
}

const IS_WIN32 = typeof process !== 'undefined' && process.platform === 'win32'

function isPathSeparator(code: number): boolean {
  return code === 0x2f || (IS_WIN32 && code === 0x5c)
}

function extractLookupExtension(filenameOrExt: string): string {
  let end = filenameOrExt.length
  while (end > 0 && isPathSeparator(filenameOrExt.charCodeAt(end - 1))) {
    end--
  }
  if (end === 0) {
    return ''
  }
  let sep = -1
  let dot = -1
  for (let i = end - 1; i >= 0; i--) {
    const code = filenameOrExt.charCodeAt(i)
    if (isPathSeparator(code)) {
      sep = i
      break
    }
    if (dot === -1 && code === 0x2e) {
      dot = i
    }
  }
  if (dot === -1) {
    return sep === -1 ? filenameOrExt.slice(0, end).toLowerCase() : ''
  }
  if (dot === end - 1 || (sep >= 0 && dot === sep + 1)) {
    return ''
  }
  return filenameOrExt.slice(dot + 1, end).toLowerCase()
}

/** Looks up the MIME type for a file path or bare extension (parity with mime-types lookup). */
export function lookupMimeType(filenameOrExt: string): string | false {
  if (typeof filenameOrExt !== 'string' || filenameOrExt.length === 0) {
    return false
  }
  const extension = extractLookupExtension(filenameOrExt)
  if (extension.length === 0) {
    return false
  }
  return getExtensionToMimeMap().get(extension) ?? false
}
