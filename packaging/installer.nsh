!macro customWelcomePage
  Var JoiWelcome
  Var JoiStart
  !insertmacro skipPageIfUpdated
  !define MUI_WELCOMEPAGE_TITLE "$JoiWelcome"
  !define MUI_WELCOMEPAGE_TEXT "$JoiStart"
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customInit
  ${If} $LANGUAGE == 2052
    StrCpy $JoiWelcome "安装 Joi"
    StrCpy $JoiStart "你可以选择安装位置。安装后会在桌面和开始菜单创建快捷方式。$\r$\n$\r$\n首次设置时，Joi 会为你准备好 5 个场景和 10 位 Agent。$\r$\n$\r$\n编辑部、产品开发、增长运营、会议跟进、出行规划$\r$\n$\r$\n可以稍后再连接模型。"
  ${ElseIf} $LANGUAGE == 1028
    StrCpy $JoiWelcome "安裝 Joi"
    StrCpy $JoiStart "你可以選擇安裝位置。安裝後會在桌面和開始功能表建立捷徑。$\r$\n$\r$\n首次設定時，Joi 會準備好 5 個場景和 10 位 Agent。$\r$\n$\r$\n編輯部、產品開發、成長營運、會議追蹤、出行規劃$\r$\n$\r$\n可以稍後再連接模型。"
  ${Else}
    StrCpy $JoiWelcome "Install Joi"
    StrCpy $JoiStart "Choose an installation folder for Joi. Setup will create desktop and Start menu shortcuts.$\r$\n$\r$\nJoi sets up five scenes and ten agents for writing, product development, growth, meeting follow-up and travel when you first sign in.$\r$\n$\r$\nYou can connect a model later."
  ${EndIf}
!macroend
